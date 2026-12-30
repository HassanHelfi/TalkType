(() => {
  if (globalThis.persianDictationFieldInstalled) return;
  globalThis.persianDictationFieldInstalled = true;

  const lifetime = new AbortController();
  const { signal } = lifetime;
  const workspaceEditor = window === window.top && location.origin === "https://docs.google.com"
    ? /^\/(document|spreadsheets|presentation|drawings)\/(?:u\/\d+\/)?d\/[^/]+/.exec(location.pathname)?.[1]
    : null;
  const sheetsPage = workspaceEditor === "spreadsheets";
  const doubleTapMs = 350;
  const clickMs = 300;
  const resultWatchdogMs = 35000;
  let resultWatchdog;
  let workspaceChild = false;
  let panelHost;
  let panel;
  let panelDot;
  let panelHelp;
  let panelText;
  let panelActions;
  let copyButton;
  let closeButton;
  let languageBadge;
  let chosenLanguage;
  let languageRequest = 0;
  let languageStale = true;
  let target;
  let notice;
  let noticeTimer;
  const textTypes = new Set(["text", "search", "tel", "url"]);
  const validThemes = new Set(["aurora", "sand", "sage", "obsidian", "plum"]);
  const legacyThemeMap = {
    ocean: "aurora",
    sunset: "sand",
    emerald: "sage",
    lavender: "plum",
    midnight: "obsidian",
  };
  let fontLoaded = false;

  function ensureFont() {
    if (fontLoaded || !extensionAvailable() || typeof FontFace !== "function" || !document.fonts) return;
    fontLoaded = true;
    try {
      const url = chrome.runtime.getURL("assets/fonts/Vazirmatn-Variable.ttf");
      const face = new FontFace("TalkTypeVazir", `url("${url}") format("truetype")`, {
        weight: "100 900",
        display: "swap",
      });
      void face.load().then(loaded => {
        if (!signal.aborted) document.fonts.add(loaded);
      }).catch(() => {});
    } catch {}
  }

  function activeTheme() {
    if (validThemes.has(settings.theme)) return settings.theme;
    if (Object.hasOwn(legacyThemeMap, settings.theme)) return legacyThemeMap[settings.theme];
    return "aurora";
  }

  function applyTheme() {
    const theme = activeTheme();
    if (iconHost) iconHost.dataset.theme = theme;
    if (panelHost) panelHost.dataset.theme = theme;
  }

  function show(text, persistent = false, kind = "info") {
    clearTimeout(noticeTimer);
    if (!iconHost) makeIcon();
    notice.textContent = text;
    notice.dataset.kind = kind;
    notice.hidden = false;
    refreshIcon();
    if (!persistent) {
      noticeTimer = setTimeout(() => {
        notice.hidden = true;
        refreshIcon();
      }, 2800);
    }
  }

  function isTextField(element) {
    return element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement && textTypes.has(element.type));
  }

  const mac = /^mac/i.test(navigator.userAgentData?.platform || navigator.platform);
  const defaults = {
    enabled: false, holdCode: mac ? "AltRight" : "ControlRight",
    holdLabel: mac ? "Option راست" : "Control راست", advanceAfterDictation: false,
    showFieldIcon: true, disabledHosts: [],
    theme: "aurora",
  };
  const settings = { ...defaults };

  function siteDisabled() {
    const list = Array.isArray(settings.disabledHosts) ? settings.disabledHosts : [];
    if (!list.length) return false;
    const host = (workspaceChild ? "docs.google.com" : location.hostname).toLowerCase();
    if (!host) return false;
    return list.some(entry => typeof entry === "string" && entry.trim().toLowerCase().replace(/\.+$/, "") === host);
  }
  // A latched hold keeps recording after the key or pointer is released.
  let hold;
  let pendingHold;
  let stopTap;
  let lastTap = -Infinity;
  let latchStoppedAt = -Infinity;
  let iconFollowsField = false;
  let iconHost;
  let icon;
  let iconState = "idle";
  let frameRequest;

  function dispose() {
    if (signal.aborted) return;
    lifetime.abort();
    clearTimeout(pendingHold?.timer);
    clearTimeout(noticeTimer);
    clearTimeout(resultWatchdog);
    if (frameRequest !== undefined) cancelAnimationFrame(frameRequest);
    hold = null;
    pendingHold = null;
    target = null;
    iconHost?.remove();
    panelHost?.remove();
  }

  function extensionAvailable() {
    if (signal.aborted) return false;
    if (globalThis.chrome?.runtime?.id) return true;
    dispose();
    return false;
  }

  function handleContextError(error) {
    if (!extensionAvailable() || error?.message?.includes("Extension context invalidated")) {
      dispose();
      return true;
    }
    return false;
  }

  function editingTarget() {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    while (element?.isContentEditable && element.parentElement?.isContentEditable) {
      element = element.parentElement;
    }
    return element;
  }

  function editorSelection(element) {
    return element.getRootNode().getSelection?.() ?? document.getSelection();
  }

  function canDictate(element) {
    return element && (isTextField(element)
      ? !element.readOnly && !element.matches(":disabled")
      : element.isContentEditable);
  }

  function focusNext(element) {
    const candidates = Array.from(element.getRootNode().querySelectorAll("input, textarea, [contenteditable]"))
      .filter(field => canDictate(field) && (field.tabIndex >= 0 || (field.isContentEditable && !field.hasAttribute("tabindex"))) &&
        (!field.isContentEditable || !field.parentElement?.isContentEditable) &&
        !field.closest("[inert]") && field.getClientRects().length > 0 &&
        getComputedStyle(field).visibility === "visible")
      .sort((a, b) => (a.tabIndex > 0 ? a.tabIndex : Infinity) - (b.tabIndex > 0 ? b.tabIndex : Infinity));
    const index = candidates.indexOf(element);
    if (index >= 0) candidates[index + 1]?.focus();
  }

  async function send(command, key, details = {}) {
    if (!extensionAvailable()) return false;
    try {
      return await chrome.runtime.sendMessage({ to: "background", command, key, ...details });
    } catch (error) {
      if (handleContextError(error)) return false;
      throw error;
    }
  }

  function press(source, latched = false) {
    if (!extensionAvailable() || !settings.enabled || siteDisabled() || hold || target) return;
    if (workspaceChild) {
      hold = { key: "", source, relayed: true };
      void send("workspace-key", "", { action: "start" }).then(accepted => {
        if (!accepted && hold?.relayed) hold = null;
      }).catch(() => { if (hold?.relayed) hold = null; });
      return;
    }
    const key = crypto.getRandomValues(new Uint32Array(4)).join("-");
    if (!capture(key)) return;
    hold = { key, source, latched, startedAt: performance.now() };
    target.continuous = latched;
    iconState = "loading";
    refreshIcon();
    void send("start", key, { continuous: latched }).then(accepted => {
      if (accepted === true || target?.key !== key) return;
      finishLocally(key, accepted === "busy"
        ? "دیکتهٔ دیگری در حال ضبط است. اول همان را متوقف کن."
        : "دیکته آماده نیست. تنظیمات افزونه را بررسی کن.");
    }, () => finishLocally(key, "صفحه را تازه کن و دوباره امتحان کن."));
  }

  function pressLatched(source) {
    // An eager double click or double tap on stop must not start a new dictation.
    if (performance.now() - latchStoppedAt > 500) press(source, true);
  }

  function latch() {
    if (!hold || hold.latched || target?.key !== hold.key) return;
    hold.latched = true;
    target.continuous = true;
    void send("latch", hold.key).catch(() => {});
    if (iconState === "recording") showRecording();
    refreshIcon();
  }

  function abandon() {
    if (!hold?.latched) release(false, true);
    refreshIcon();
  }

  function showRecording() {
    const language = target?.language ? ` · ${target.language.label}` : "";
    show((hold?.latched ? "در حال ضبط · برای پایان کلیک کن" : "در حال ضبط · برای پایان رها کن") + language, true, "recording");
  }

  function release(advance = settings.advanceAfterDictation, cancel = false) {
    if (!extensionAvailable()) return;
    if (pendingHold) {
      clearTimeout(pendingHold.timer);
      pendingHold = null;
    }
    if (!hold) {
      if (!target && iconState !== "idle") {
        iconState = "idle";
        refreshIcon();
      }
      return;
    }
    const { key, relayed, latched } = hold;
    hold = null;
    stopTap = null;
    if (latched) latchStoppedAt = performance.now();
    if (relayed) {
      void send("workspace-key", "", { action: cancel ? "cancel" : "stop" }).catch(() => {});
      return;
    }
    if (!cancel && target?.workspace) {
      target.destination = workspaceDestination();
      panelHelp.textContent = "در حال نهایی‌کردن متن…";
    }
    iconState = "processing";
    refreshIcon();
    clearTimeout(resultWatchdog);
    resultWatchdog = setTimeout(() => {
      if (target?.key === key) {
        finishLocally(key, "پاسخی از موتور تبدیل گفتار دریافت نشد. دوباره تلاش کن.", "error");
      }
    }, resultWatchdogMs);
    void send(cancel ? "cancel" : "stop", key, { advance }).then(accepted => {
      if (!accepted && target?.key === key) finishLocally(key, "");
    }, () => finishLocally(key, ""));
  }

  function finishLocally(key, message, kind = "info") {
    if (target?.key !== key) return;
    clearTimeout(resultWatchdog);
    resultWatchdog = undefined;
    if (hold?.key === key) hold = null;
    target = null;
    stopTap = null;
    if (panel) {
      panelDot.dataset.active = "false";
      if (panelActions.hidden) panel.hidden = true;
      copyButton.disabled = !panelText.value.trim();
      closeButton.disabled = false;
    }
    iconState = "idle";
    refreshIcon();
    if (message) show(message, false, kind);
    else if (notice) notice.hidden = true;
  }

  function consume(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function anotherModifier(event) {
    return (event.altKey && !event.code.startsWith("Alt")) ||
      (event.ctrlKey && !event.code.startsWith("Control")) ||
      (event.shiftKey && !event.code.startsWith("Shift")) ||
      (event.metaKey && !event.code.startsWith("Meta"));
  }

  function isModifier(code) {
    return code === "AltRight" || code === "ControlRight";
  }

  window.addEventListener("keydown", event => {
    if (!event.isTrusted || !extensionAvailable() || !settings.enabled || siteDisabled()) return;
    if (event.code !== settings.holdCode) {
      lastTap = -Infinity;
      stopTap = null;
    }
    if (event.code === "Escape" && (hold || pendingHold)) {
      consume(event);
      release(false, true);
      return;
    }
    if (event.code === "Escape" && workspaceChild) {
      void send("workspace-key", "", { action: "escape" }).catch(() => {});
      return;
    }
    if (hold?.latched) {
      if (event.code !== settings.holdCode || event.isComposing || anotherModifier(event)) return;
      if (isModifier(event.code)) {
        // Stop on release, so shortcuts that use this modifier still work while recording.
        if (!event.repeat) stopTap = event.code;
      } else {
        consume(event);
        if (!event.repeat) release();
      }
      return;
    }
    const source = hold?.source ?? pendingHold?.source;
    if (isModifier(source) && event.code !== source) {
      release(false, true);
      return;
    }
    const element = editingTarget();
    if (event.isComposing || event.code !== settings.holdCode ||
        (!workspaceEditor && !workspaceChild && !canDictate(element))) return;
    if (!hold && anotherModifier(event)) return;

    if (!isModifier(event.code)) {
      consume(event);
      if (!event.repeat) press(event.code);
      return;
    }
    if (event.repeat || hold || pendingHold) return;
    // A quick modifier press is often the beginning of a browser or OS shortcut.
    const modifier = event.code;
    if (!workspaceChild && event.timeStamp - lastTap <= doubleTapMs) {
      lastTap = -Infinity;
      pressLatched(modifier);
      return;
    }
    const timer = setTimeout(() => {
      pendingHold = null;
      if (workspaceEditor || workspaceChild || editingTarget() === element) press(modifier);
    }, 160);
    pendingHold = { source: modifier, timer };
  }, { capture: true, signal });
  window.addEventListener("keyup", event => {
    if (!event.isTrusted || !extensionAvailable() || siteDisabled()) return;
    if (hold?.latched) {
      if (stopTap === event.code) release();
      return;
    }
    if (pendingHold?.source === event.code) {
      clearTimeout(pendingHold.timer);
      pendingHold = null;
      const double = event.timeStamp - lastTap <= doubleTapMs;
      lastTap = double ? -Infinity : event.timeStamp;
      if (workspaceChild) {
        void send("workspace-key", "", { action: double ? "double-tap" : "tap" }).catch(() => {});
      }
      return;
    }
    if (hold?.source !== event.code) return;
    if (!isModifier(event.code)) consume(event);
    release();
  }, { capture: true, signal });
  window.addEventListener("blur", abandon, { signal });
  window.addEventListener("focus", resumeField, { signal });
  window.addEventListener("pagehide", () => {
    if (target) release(false, true);
  }, { signal });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) abandon();
    else resumeField();
  }, { signal });
  document.addEventListener("focusin", resumeField, { signal });
  document.addEventListener("focusout", () => {
    queueMicrotask(() => {
      if (target && !target.workspace && editingTarget() !== target.element) abandon();
      refreshIcon();
    });
  }, { signal });
  function followField() {
    if (iconFollowsField) refreshIcon();
  }
  window.addEventListener("scroll", followField, { capture: true, passive: true, signal });
  window.addEventListener("resize", followField, { passive: true, signal });

  async function readLanguage() {
    const request = ++languageRequest;
    if (!settings.enabled) return;
    const language = await send("current-language", "").catch(() => null);
    if (request !== languageRequest || !extensionAvailable()) return;
    chosenLanguage = language;
    refreshIcon();
  }

  function showLanguage(label) {
    const language = target?.language ?? chosenLanguage;
    if (languageStale) {
      languageStale = false;
      void readLanguage();
    }
    languageBadge.hidden = !language;
    languageBadge.textContent = language?.code.toUpperCase() ?? "";
    icon.title = language ? `${label} · ${language.label}` : `${label} · زبان دیکته انتخاب نشده`;
    icon.setAttribute("aria-label", `TalkType · ${icon.title}`);
  }

  function makeIcon() {
    ensureFont();
    iconHost = document.createElement("span");
    iconHost.setAttribute("data-talktype-icon", "");
    iconHost.dataset.theme = activeTheme();
    iconHost.style.cssText = "all:initial;position:fixed;z-index:2147483646;display:none";
    const shadow = iconHost.attachShadow({ mode: "open" });
    shadow.adoptedStyleSheets = [makeStyle()];
    icon = document.createElement("button");
    icon.type = "button";
    icon.className = "mic-btn";
    icon.dataset.state = iconState;
    icon.tabIndex = -1;
    icon.setAttribute("aria-label", "TalkType · دیکته");
    icon.innerHTML =
      '<svg class="glyph glyph-mic" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="9" y="2.8" width="6" height="10.4" rx="3" fill="currentColor" fill-opacity=".18"></rect>' +
      '<path d="M5.8 10.6a6.2 6.2 0 0 0 12.4 0"></path>' +
      '<path d="M12 17v3.8M9 20.8h6"></path></svg>' +
      '<span class="glyph glyph-wave" aria-hidden="true"><span></span><span></span><span></span></span>' +
      '<svg class="glyph glyph-spin" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">' +
      '<path d="M12 3a9 9 0 1 0 9 9"></path></svg>';
    icon.addEventListener("pointerdown", event => {
      if (!event.isTrusted || !extensionAvailable() || event.button !== 0) return;
      consume(event);
      if (hold?.latched) {
        // The second half of a double click must not undo the first.
        if (performance.now() - hold.startedAt > 400) release();
        return;
      }
      if (performance.now() - latchStoppedAt <= 500) return;
      press("pointer");
      if (hold?.source === "pointer") icon.setPointerCapture(event.pointerId);
    }, { signal });
    icon.addEventListener("pointerup", event => {
      if (!event.isTrusted || !extensionAvailable() || hold?.source !== "pointer" || hold.latched) return;
      consume(event);
      if (performance.now() - hold.startedAt < clickMs) latch();
      else release();
    }, { signal });
    for (const type of ["pointercancel", "lostpointercapture"]) {
      icon.addEventListener(type, () => {
        if (hold?.source === "pointer" && !hold.latched) release(false, true);
      }, { signal });
    }
    notice = document.createElement("span");
    notice.setAttribute("role", "status");
    notice.dataset.kind = "info";
    notice.lang = "fa";
    notice.hidden = true;
    languageBadge = document.createElement("span");
    languageBadge.className = "language-badge";
    languageBadge.hidden = true;
    languageBadge.setAttribute("aria-hidden", "true");
    shadow.append(icon, languageBadge, notice);
    document.documentElement.append(iconHost);
  }

  function makeStyle() {
    const style = new CSSStyleSheet();
    style.replaceSync(`
      :host {
        --tt-font: "TalkTypeVazir", system-ui, "Segoe UI", Tahoma, sans-serif;
        --tt-accent: #4f46e5;
        --tt-accent-2: #06b6d4;
        --tt-ink: #3730a3;
        --tt-soft: rgba(79, 70, 229, 0.10);
        --tt-ring: rgba(79, 70, 229, 0.34);
        --tt-surface: rgba(255, 255, 255, 0.96);
        --tt-field: #f4f7fc;
        --tt-line: rgba(15, 23, 42, 0.11);
        --tt-text: #0f172a;
        --tt-muted: #5a6a82;
        --tt-toast-bg: #111827;
        --tt-toast-fg: #f8fafc;
        --tt-btn-fg: #ffffff;
        --tt-shadow: 0 14px 36px -12px rgba(15, 23, 42, 0.28), 0 2px 6px rgba(15, 23, 42, 0.08);
      }
      :host([data-theme="sand"]) {
        --tt-accent: #c4552d;
        --tt-accent-2: #e08a46;
        --tt-ink: #9a3918;
        --tt-soft: rgba(196, 85, 45, 0.11);
        --tt-ring: rgba(196, 85, 45, 0.32);
        --tt-surface: rgba(255, 252, 247, 0.97);
        --tt-field: #f7f1e7;
        --tt-line: rgba(92, 62, 38, 0.14);
        --tt-text: #2a1f17;
        --tt-muted: #766050;
        --tt-toast-bg: #2a1d15;
      }
      :host([data-theme="sage"]) {
        --tt-accent: #0f766e;
        --tt-accent-2: #14b8a6;
        --tt-ink: #115e59;
        --tt-soft: rgba(15, 118, 110, 0.10);
        --tt-ring: rgba(15, 118, 110, 0.32);
        --tt-surface: rgba(251, 254, 252, 0.97);
        --tt-field: #f0f7f3;
        --tt-line: rgba(19, 58, 44, 0.12);
        --tt-text: #132820;
        --tt-muted: #4b6d5f;
        --tt-toast-bg: #10241d;
      }
      :host([data-theme="obsidian"]) {
        --tt-accent: #38bdf8;
        --tt-accent-2: #34d399;
        --tt-ink: #bae6fd;
        --tt-soft: rgba(56, 189, 248, 0.14);
        --tt-ring: rgba(56, 189, 248, 0.40);
        --tt-surface: rgba(19, 24, 34, 0.96);
        --tt-field: #0f131c;
        --tt-line: rgba(255, 255, 255, 0.11);
        --tt-text: #f1f5f9;
        --tt-muted: #90a1b8;
        --tt-toast-bg: #0b0e14;
        --tt-toast-fg: #f1f5f9;
        --tt-btn-fg: #07131d;
        --tt-shadow: 0 18px 42px -12px rgba(0, 0, 0, 0.78), 0 2px 8px rgba(0, 0, 0, 0.45);
      }
      :host([data-theme="plum"]) {
        --tt-accent: #a78bfa;
        --tt-accent-2: #f472b6;
        --tt-ink: #e9d5ff;
        --tt-soft: rgba(167, 139, 250, 0.18);
        --tt-ring: rgba(167, 139, 250, 0.42);
        --tt-surface: rgba(28, 21, 43, 0.96);
        --tt-field: #150f22;
        --tt-line: rgba(216, 180, 254, 0.16);
        --tt-text: #f5f2ff;
        --tt-muted: #ab9bc7;
        --tt-toast-bg: #140e22;
        --tt-toast-fg: #f5f2ff;
        --tt-btn-fg: #140c21;
        --tt-shadow: 0 18px 42px -12px rgba(5, 2, 12, 0.85), 0 2px 8px rgba(0, 0, 0, 0.48);
      }

      .mic-btn {
        appearance:none;box-sizing:border-box;cursor:pointer;width:28px;height:28px;
        padding:0;border:1px solid rgba(255,255,255,0.28);border-radius:10px;
        color:var(--tt-btn-fg);background:linear-gradient(135deg,var(--tt-accent),var(--tt-accent-2));
        box-shadow:0 4px 12px -2px var(--tt-ring),0 1px 2px rgba(0,0,0,0.16),inset 0 1px 0 rgba(255,255,255,0.28);
        display:grid;place-items:center;touch-action:none;
        transition:transform .14s ease,filter .14s ease,box-shadow .2s ease;
      }
      .mic-btn:hover { transform:translateY(-1px) scale(1.06);filter:brightness(1.06) }
      .mic-btn:active { transform:scale(0.94) }
      .mic-btn[data-state=recording] {
        color:#fff;background:linear-gradient(135deg,#e11d48,#f43f5e);border-color:rgba(255,255,255,0.38);
        animation:tt-pulse 1.35s ease-out infinite;
      }
      .mic-btn[data-state=loading],.mic-btn[data-state=processing] {
        color:var(--tt-btn-fg);background:linear-gradient(135deg,var(--tt-accent),var(--tt-accent-2));
        opacity:.94;
      }

      .glyph { display:none }
      .mic-btn[data-state=idle] .glyph-mic,
      .mic-btn:not([data-state]) .glyph-mic { display:block }
      .mic-btn[data-state=recording] .glyph-wave {
        display:flex;align-items:center;gap:2.5px;height:13px;
      }
      .glyph-wave span {
        width:2.4px;height:6px;border-radius:2px;background:#fff;
        animation:tt-wave .85s ease-in-out infinite;
      }
      .glyph-wave span:nth-child(2) { height:12px;animation-delay:.18s }
      .glyph-wave span:nth-child(3) { height:8px;animation-delay:.36s }
      .mic-btn[data-state=loading] .glyph-spin,
      .mic-btn[data-state=processing] .glyph-spin {
        display:block;animation:tt-spin .8s linear infinite;
      }

      [role=status] {
        position:absolute;bottom:calc(100% + 9px);right:0;display:block;
        box-sizing:border-box;width:max-content;max-width:min(242px,85vw);padding:5.5px 10.5px;
        border-radius:9px;color:var(--tt-toast-fg);background:var(--tt-toast-bg);
        border:1px solid rgba(255,255,255,0.12);
        text-align:right;direction:rtl;pointer-events:none;
        font:500 11px/1.55 var(--tt-font);
        box-shadow:0 8px 22px rgba(0,0,0,0.26);
        backdrop-filter:blur(8px);
        animation:tt-pop .16s ease;
      }
      [role=status][data-kind=recording] { background:#881337;border-color:rgba(251,113,133,0.48);color:#fff }
      [role=status][data-kind=error] { background:#9f1239;border-color:rgba(253,164,175,0.52);color:#fff }
      [role=status][data-kind=success] { background:#065f46;border-color:rgba(110,231,183,0.45);color:#ecfdf5 }
      [role=status][hidden] { display:none }

      .language-badge {
        position:absolute;bottom:-5px;right:-6px;padding:0 3.5px;border-radius:5px;
        border:1.5px solid var(--tt-surface);background:var(--tt-toast-bg);color:#fff;
        pointer-events:none;font:700 8px/1.4 system-ui,sans-serif;direction:ltr;
        box-shadow:0 2px 5px rgba(0,0,0,0.24);
      }
      .language-badge[hidden] { display:none }

      .copy-panel {
        width:min(320px,calc(100vw - 32px));box-sizing:border-box;padding:13px;
        border:1px solid var(--tt-line);border-radius:16px;
        background:var(--tt-surface);color:var(--tt-text);
        box-shadow:var(--tt-shadow),inset 0 1px 0 rgba(255,255,255,0.08);
        backdrop-filter:blur(12px);direction:rtl;
        font:13px/1.6 var(--tt-font);
        animation:tt-pop .18s ease;
      }
      .copy-panel[hidden] { display:none }
      .copy-header {
        display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;
      }
      .copy-title {
        display:flex;align-items:center;gap:7px;font-size:13px;font-weight:800;color:var(--tt-text);letter-spacing:-0.02em;
      }
      .copy-dot {
        width:8px;height:8px;border-radius:50%;background:linear-gradient(135deg,var(--tt-accent),var(--tt-accent-2));
      }
      .copy-dot[data-active=true] {
        background:#e11d48;animation:tt-pulse 1.3s ease-out infinite;
      }
      .copy-panel p { margin:0 0 8px;font-size:11px;color:var(--tt-muted);line-height:1.55 }
      .copy-panel textarea {
        box-sizing:border-box;width:100%;margin:0 0 10px;padding:9px 11px;
        min-height:84px;resize:vertical;border:1px solid var(--tt-line);border-radius:11px;
        color:var(--tt-text);background:var(--tt-field);font:inherit;outline:none;
        transition:border-color .16s ease,box-shadow .16s ease;
      }
      .copy-panel textarea:focus {
        border-color:var(--tt-accent);box-shadow:0 0 0 3px var(--tt-soft);
      }
      .copy-panel[data-preview] { pointer-events:none }
      .copy-panel[data-preview] textarea { resize:none;margin-bottom:0 }
      .copy-actions { display:flex;gap:7px }
      .copy-actions[hidden] { display:none }
      .copy-actions button {
        appearance:none;cursor:pointer;border-radius:10px;padding:7px 12px;
        font:600 12px/1.3 var(--tt-font);border:1px solid transparent;
        transition:transform .12s ease,filter .14s ease,background-color .14s ease;
      }
      .copy-actions button:active:not(:disabled) { transform:scale(0.97) }
      .copy-actions .btn-copy {
        flex:1;color:var(--tt-btn-fg);background:linear-gradient(135deg,var(--tt-accent),var(--tt-accent-2));
        box-shadow:0 4px 12px -4px var(--tt-ring);
      }
      .copy-actions .btn-copy:hover:not(:disabled) { filter:brightness(1.06) }
      .copy-actions .btn-close {
        color:var(--tt-muted);background:transparent;border-color:var(--tt-line);
      }
      .copy-actions .btn-close:hover:not(:disabled) {
        background:var(--tt-soft);color:var(--tt-text);
      }
      .copy-actions button:disabled { opacity:.45;cursor:default }

      @keyframes tt-pulse {
        0% { box-shadow:0 0 0 0 rgba(225,29,72,0.55) }
        70% { box-shadow:0 0 0 8px rgba(225,29,72,0) }
        100% { box-shadow:0 0 0 0 rgba(225,29,72,0) }
      }
      @keyframes tt-wave {
        0%,100% { transform:scaleY(.45) }
        50% { transform:scaleY(1) }
      }
      @keyframes tt-spin {
        to { transform:rotate(360deg) }
      }
      @keyframes tt-pop {
        from { opacity:0;transform:translateY(3px) }
        to { opacity:1;transform:translateY(0) }
      }
      @media (prefers-reduced-motion: reduce) {
        .mic-btn,.copy-dot,[role=status],.copy-panel,.glyph-wave span,.glyph-spin {
          animation:none !important;transition:none !important;
        }
      }
    `);
    return style;
  }

  function makeCopyPanel() {
    ensureFont();
    panelHost = document.createElement("span");
    panelHost.dataset.theme = activeTheme();
    panelHost.style.cssText = "all:initial;position:fixed;z-index:2147483646;bottom:76px;right:16px";
    const shadow = panelHost.attachShadow({ mode: "open" });
    shadow.adoptedStyleSheets = [makeStyle()];
    panel = document.createElement("section");
    panel.className = "copy-panel";
    panel.hidden = true;
    panel.setAttribute("aria-label", "متن دیکتهٔ TalkType");

    const header = document.createElement("div");
    header.className = "copy-header";
    const title = document.createElement("div");
    title.className = "copy-title";
    panelDot = document.createElement("span");
    panelDot.className = "copy-dot";
    panelDot.dataset.active = "false";
    const titleText = document.createElement("span");
    titleText.textContent = "TalkType";
    titleText.lang = "en";
    titleText.dir = "ltr";
    title.append(panelDot, titleText);
    header.append(title);
    panelHelp = document.createElement("p");
    panelText = document.createElement("textarea");
    panelText.readOnly = true;
    panelText.dir = "auto";
    panelText.rows = 3;
    panelText.setAttribute("aria-label", "متن دیکته");
    copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "btn-copy";
    copyButton.textContent = "کپی متن";
    copyButton.disabled = true;
    closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "btn-close";
    closeButton.textContent = "بستن";
    panelActions = document.createElement("div");
    panelActions.className = "copy-actions";
    for (const button of [copyButton, closeButton]) {
      button.addEventListener("pointerdown", event => event.preventDefault(), { signal });
      panelActions.append(button);
    }
    let copiedTimer;
    copyButton.addEventListener("click", async event => {
      if (!event.isTrusted || !panelText.value.trim()) return;
      try {
        await navigator.clipboard.writeText(panelText.value);
        copyButton.textContent = "کپی شد ✓";
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => { copyButton.textContent = "کپی متن"; }, 2200);
        show("کپی شد", false, "success");
      } catch {
        panelText.focus();
        panelText.select();
        show("متن انتخاب شد. کلید کپی را بزن.", false, "info");
      }
    }, { signal });
    closeButton.addEventListener("click", () => { panel.hidden = true; }, { signal });
    panel.append(header, panelHelp, panelText, panelActions);
    shadow.append(panel);
    document.documentElement.append(panelHost);
  }

  function writePanelText(text) {
    panelText.value = text;
    panelText.scrollTop = panelText.scrollHeight;
  }

  function showPanel(text, help, previewing = false) {
    if (!panel) makeCopyPanel();
    panelDot.dataset.active = String(previewing || Boolean(target));
    panelHelp.textContent = help;
    writePanelText(text);
    panel.toggleAttribute("data-preview", previewing);
    panelActions.hidden = previewing;
    panelText.tabIndex = previewing ? -1 : 0;
    panel.hidden = false;
  }

  function refreshIcon() {
    if (!extensionAvailable() || frameRequest !== undefined) return;
    frameRequest = requestAnimationFrame(() => {
      frameRequest = undefined;
      if (!extensionAvailable()) return;
      const disabledHere = !settings.enabled || siteDisabled();
      const activeSession = Boolean(target);
      const noticeVisible = Boolean(notice && !notice.hidden);

      if (disabledHere && !activeSession) {
        iconFollowsField = false;
        if (iconHost && !noticeVisible) iconHost.style.display = "none";
        return;
      }

      if (workspaceEditor || workspaceChild) {
        if (!disabledHere && workspaceEditor && (settings.showFieldIcon || activeSession || noticeVisible)) {
          if (!iconHost) makeIcon();
          iconHost.style.display = "block";
          iconHost.style.left = iconHost.style.top = "";
          iconHost.style.bottom = "16px";
          iconHost.style.right = "16px";
          icon.dataset.state = iconState;
          showLanguage(iconLabel());
        } else if (iconHost) {
          iconHost.style.display = "none";
        }
        return;
      }
      const recording = target && hold?.latched;
      const wantPinnedOnly = !settings.showFieldIcon;
      if (wantPinnedOnly) {
        iconFollowsField = false;
        if (activeSession || noticeVisible) pinIcon();
        else if (iconHost) iconHost.style.display = "none";
        return;
      }

      const element = recording ? target.element : editingTarget();
      iconFollowsField = !disabledHere && canDictate(element);
      const bounds = iconFollowsField && !(recording && !element.isConnected)
        ? element.getBoundingClientRect() : null;
      if (!bounds || bounds.width < 72 || bounds.height < 22 || bounds.bottom < 0 ||
          bounds.top >= innerHeight || bounds.right < 0 || bounds.left >= innerWidth) {
        // The stop button stays reachable for as long as the microphone is on.
        if (activeSession || noticeVisible) pinIcon();
        else if (iconHost) iconHost.style.display = "none";
        return;
      }
      if (!iconHost) makeIcon();
      iconHost.style.right = iconHost.style.bottom = "";
      const rtl = getComputedStyle(element).direction === "rtl";
      const preferredX = rtl ? bounds.left + 4 : bounds.right - 32;
      const multiline = (element instanceof HTMLTextAreaElement || element.isContentEditable) && bounds.height > 56;
      const preferredY = multiline ? bounds.bottom - 34 : bounds.top + (bounds.height - 28) / 2;
      iconHost.style.left = `${Math.max(0, Math.min(preferredX, innerWidth - 28))}px`;
      iconHost.style.top = `${Math.max(0, Math.min(preferredY, innerHeight - 28))}px`;
      iconHost.style.display = "block";
      notice.style.bottom = preferredY < 37 ? "auto" : "";
      notice.style.top = preferredY < 37 ? "calc(100% + 6px)" : "";
      notice.style.right = preferredX < 200 ? "auto" : "";
      notice.style.left = preferredX < 200 ? "0" : "";
      icon.dataset.state = iconState;
      languageBadge.style.right = preferredX > innerWidth - 30 ? "0" : "";
      showLanguage(iconLabel());
    });
  }

  function pinIcon() {
    if (!iconHost) makeIcon();
    iconHost.style.left = iconHost.style.top = "";
    iconHost.style.right = iconHost.style.bottom = "16px";
    iconHost.style.display = "block";
    notice.style.top = notice.style.bottom = notice.style.left = notice.style.right = "";
    languageBadge.style.right = "";
    icon.dataset.state = iconState;
    showLanguage(iconLabel());
  }

  function iconLabel() {
    if (iconState === "recording") return hold?.latched ? "در حال ضبط، برای پایان کلیک کن" : "در حال ضبط";
    return `برای دیکته کلیک کن یا ${settings.holdLabel} را نگه دار`;
  }

  async function readSettings() {
    if (!extensionAvailable()) return;
    try {
      const saved = await chrome.storage.local.get(Object.keys(settings));
      if (!extensionAvailable()) return;
      Object.assign(settings, saved);
      applyTheme();
      refreshIcon();
    } catch (error) {
      if (!handleContextError(error)) console.warn("TalkType could not read settings:", error);
    }
  }

  void readSettings();
  if (window !== window.top && Array.from(location.ancestorOrigins).includes("https://docs.google.com")) {
    void send("workspace-context", "").then(value => {
      workspaceChild = value === true;
      refreshIcon();
    }).catch(() => {});
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !extensionAvailable()) return;
    for (const name of Object.keys(settings)) {
      if (name in changes) settings[name] = changes[name].newValue ?? defaults[name];
    }
    if (changes.theme) applyTheme();
    if (!settings.enabled || siteDisabled()) release(false, true);
    if (changes.enabled || changes.disabledLanguages || changes.dictationLanguage || changes.modelRevision) {
      languageStale = true;
    }
    refreshIcon();
  });

  function capture(key) {
    const element = editingTarget();
    const session = { key, element, text: "", committed: "" };
    if (workspaceEditor && (sheetsPage || workspaceEditor === "document" || !canDictate(element))) {
      if (!iconHost) makeIcon();
      target = { ...session, workspace: true };
      showPanel("", "در حال آماده‌سازی…", true);
      return true;
    }
    if (isTextField(element) && !element.readOnly && !element.matches(":disabled")) {
      const { selectionStart: start, selectionEnd: end, value } = element;
      target = { ...session, start, end, value, originalText: value.slice(start, end) };
      return true;
    }

    if (element?.isContentEditable) {
      const selection = editorSelection(element);
      const offsets = selectionOffsets(element, selection);
      if (offsets) {
        const { start, end } = offsets;
        const value = element.textContent;
        target = { ...session, rich: true, start, end, value, originalText: value.slice(start, end) };
        return true;
      }
    }
    target = null;
    show("اول داخل یک فیلد متنی کلیک کن.");
    return false;
  }

  function fireInput(element, text) {
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true, composed: true, inputType: text ? "insertText" : "deleteContentBackward",
      data: text || null,
    }));
  }

  function applyTextField(session, text) {
    const { element, start, end, value, originalText } = session;
    if (!isTextField(element) || element.readOnly || element.matches(":disabled") || element.value !== value) return false;
    // A continuous dictation may lose the caret while the user is elsewhere; the text itself must be unchanged.
    if (!session.continuous && (element.selectionEnd !== end ||
        element.selectionStart !== (session.text ? end : start))) return false;

    if (element instanceof HTMLInputElement) text = text.replace(/[\r\n]+/g, " ");
    if (element.maxLength >= 0) {
      text = safeTruncate(text, Math.max(0, element.maxLength - value.length + end - start));
    }
    if (text === session.text) return true;

    const dictated = text || originalText;
    const replaceFrom = start + sharedPrefix(session.text, dictated);
    const replacement = dictated.slice(replaceFrom - start);
    const expected = value.slice(0, replaceFrom) + replacement + value.slice(end);
    element.setSelectionRange(replaceFrom, end);
    if (!nativeEdit(replacement) && element.value === value) {
      element.setRangeText(replacement, replaceFrom, end, "end");
      fireInput(element, replacement);
    }

    if (element.value !== expected) return false;
    session.text = text;
    session.end = start + dictated.length;
    session.value = element.value;
    if (!text) element.setSelectionRange(start, session.end);
    return true;
  }

  function safeTruncate(text, maxLength) {
    if (text.length <= maxLength) return text;
    if (maxLength <= 0) return "";
    // Never split a UTF-16 surrogate pair.
    return /[\uD800-\uDBFF]/.test(text[maxLength - 1])
      ? text.slice(0, maxLength - 1)
      : text.slice(0, maxLength);
  }

  function sharedPrefix(before, after) {
    const limit = Math.min(before.length, after.length);
    let length = 0;
    while (length < limit && before[length] === after[length]) length++;
    // Never split a surrogate pair.
    return /[\uD800-\uDBFF]/.test(before[length - 1] ?? "") ? length - 1 : length;
  }

  function nativeEdit(text) {
    return document.execCommand(text ? "insertText" : "delete", false, text);
  }

  function selectionOffsets(element, selection) {
    if (!selection || selection.rangeCount !== 1) return null;
    const { startContainer, startOffset, endContainer, endOffset } = selection.getRangeAt(0);
    if (!element.contains(startContainer) || !element.contains(endContainer)) return null;
    const prefix = element.ownerDocument.createRange();
    prefix.selectNodeContents(element);
    prefix.setEnd(startContainer, startOffset);
    const start = prefix.toString().length;
    prefix.setEnd(endContainer, endOffset);
    return { start, end: prefix.toString().length };
  }

  function textPosition(element, offset) {
    const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (offset <= node.length) return [node, offset];
      offset -= node.length;
    }
    return [element, element.childNodes.length];
  }

  function selectOffsets(element, selection, start, end) {
    const range = document.createRange();
    range.setStart(...textPosition(element, start));
    range.setEnd(...textPosition(element, end));
    selection.removeAllRanges();
    selection.addRange(range);
    return range;
  }

  function normalizedEditorText(text) {
    return text.replaceAll(" ", " ");
  }

  function fallbackEditable(element, selection, range, replacement) {
    range.deleteContents();
    if (replacement) {
      const node = document.createTextNode(replacement);
      range.insertNode(node);
      range.setStartAfter(node);
    }
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    fireInput(element, replacement);
  }

  async function applyEditor(session, text) {
    const { element, start, end, value, originalText } = session;
    const selection = editorSelection(element);
    const offsets = selectionOffsets(element, selection);
    if (!element.isContentEditable || !selection ||
        normalizedEditorText(element.textContent) !== normalizedEditorText(value)) return false;
    if (!session.continuous && (offsets?.start !== (session.text ? end : start) || offsets.end !== end)) return false;
    text = text.replace(/[\r\n]+/g, " ");
    if (text === session.text) return true;

    const dictated = text || originalText;
    const replaceFrom = start + sharedPrefix(session.text, dictated);
    const replacement = dictated.slice(replaceFrom - start);
    const expected = value.slice(0, replaceFrom) + replacement + value.slice(end);
    const previousText = normalizedEditorText(value);
    function restoreSelection() {
      const current = selectionOffsets(element, selection);
      if (target === session && editingTarget() === element && offsets &&
          normalizedEditorText(element.textContent) === previousText &&
          current?.start === replaceFrom && current.end === end) {
        selectOffsets(element, selection, offsets.start, offsets.end);
      }
    }

    // Replacing only the changed suffix keeps a managed editor's existing text nodes intact.
    if (offsets?.start !== replaceFrom || offsets.end !== end) {
      selectOffsets(element, selection, replaceFrom, end);
      // Editors such as Lexical track selectionchange in a separate task.
      await new Promise(resolve => setTimeout(resolve, 0));
      const selected = selectionOffsets(element, selection);
      if (target !== session || editingTarget() !== element ||
          normalizedEditorText(element.textContent) !== normalizedEditorText(value) ||
          selected?.start !== replaceFrom || selected.end !== end) {
        restoreSelection();
        return false;
      }
    }

    const range = selection.getRangeAt(0).cloneRange();
    if (!nativeEdit(replacement) && normalizedEditorText(element.textContent) === previousText) {
      fallbackEditable(element, selection, range, replacement);
    }
    const expectedText = normalizedEditorText(expected);
    // Controlled editors may apply their DOM update on a later task.
    for (const delay of [0, 16, 32]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      if (target !== session || editingTarget() !== element) return false;
      if (normalizedEditorText(element.textContent) === expectedText) break;
    }
    if (normalizedEditorText(element.textContent) !== expectedText) {
      restoreSelection();
      return false;
    }

    session.text = text;
    session.end = start + dictated.length;
    session.value = element.textContent;
    if (!text) selectOffsets(element, selection, start, session.end);
    return true;
  }

  async function apply(session, text) {
    if (!session.element.isConnected || editingTarget() !== session.element) return false;
    return session.rich ? applyEditor(session, text) : applyTextField(session, text);
  }

  // Page events and background messages both edit the field, so edits run one at a time.
  function enqueue(session, task) {
    const operation = (session.work ?? Promise.resolve()).then(task);
    session.work = operation.catch(() => {});
    return operation;
  }

  function fieldFocused(session) {
    return !document.hidden && document.hasFocus() && editingTarget() === session.element;
  }

  async function preview(session, text) {
    session.pending = text;
    if (session.workspace) {
      writePanelText(text);
      return;
    }
    if (session.continuous && session.element.isConnected && !fieldFocused(session)) return;
    if (await apply(session, text)) session.pending = null;
  }

  function resumeField() {
    refreshIcon();
    const session = target;
    if (!session?.pending || session.workspace || !session.continuous || !fieldFocused(session)) return;
    void enqueue(session, async () => {
      if (target === session && session.pending && fieldFocused(session)) await preview(session, session.pending);
    }).catch(error => {
      if (!handleContextError(error)) console.warn("TalkType could not update a field:", error);
    });
  }

  function workspaceDestination() {
    if (document.hidden || !document.hasFocus()) return null;

    const active = editingTarget();
    let editor;
    let cell;
    if (sheetsPage) {
      const richEditor = document.querySelector("#waffle-rich-text-editor");
      const editingCell = active?.isContentEditable && richEditor?.contains(active);
      if (!editingCell && (canDictate(active) || active?.closest("button, [role=button], [role=menuitem]"))) {
        return null;
      }
      editor = editingCell ? active : richEditor ?? active?.closest("#waffle-grid-container, .grid-container, [role=grid]");
      cell = document.querySelector("#t-name-box input, input#t-name-box")?.value;
    } else {
      const frame = document.activeElement;
      if (!frame?.matches("iframe.docs-texteventtarget-iframe")) return null;
      const frameDocument = frame.contentDocument;
      const frameEditor = frameDocument?.activeElement;
      editor = frameEditor?.isContentEditable ? frameEditor
        : frameEditor === frameDocument?.body && frameDocument?.querySelector("[contenteditable=true]");
    }
    if (!editor?.isConnected) return null;
    const selection = editor.isContentEditable ? selectionOffsets(editor, editorSelection(editor)) : null;
    const text = editor.isContentEditable ? editor.textContent : null;
    return { active, editor, cell, selection, text };
  }

  function pasteIntoWorkspace(destination, text) {
    if (!destination) return false;
    const current = workspaceDestination();
    if (!current || current.active !== destination.active || current.editor !== destination.editor ||
        current.cell !== destination.cell || current.text !== destination.text ||
        current.selection?.start !== destination.selection?.start ||
        current.selection?.end !== destination.selection?.end) return false;

    const { editor } = current;
    // The Workspace app handles the paste. Use one event and never replace the system clipboard.
    const view = editor.ownerDocument.defaultView;
    const clipboardData = new view.DataTransfer();
    clipboardData.setData("text/plain", sheetsPage ? text.replace(/[\r\n]+/g, " ") : text);
    const paste = new view.ClipboardEvent("paste", {
      clipboardData, bubbles: true, cancelable: true, composed: true,
    });
    editor.dispatchEvent(paste);
    return paste.defaultPrevented || (current.text !== null && editor.textContent !== current.text);
  }

  function finishWorkspace(session, text) {
    if (!text.trim()) {
      finishLocally(session.key, "گفتاری تشخیص داده نشد.", "info");
      return true;
    }
    let inserted = false;
    try {
      inserted = pasteIntoWorkspace(session.destination, text);
    } catch (error) {
      console.warn("TalkType could not paste into Google Workspace:", error);
    }
    if (!inserted) showPanel(text, "متن را کپی کن و در سند یا سلول بچسبان.");
    finishLocally(session.key, inserted ? "متن به سند فرستاده شد." : "متن برای کپی آماده است.", "success");
    return true;
  }

  async function finish(session, message) {
    const { text } = message;
    if (session.workspace) return finishWorkspace(session, text);
    session.pending = text;
    if (session.continuous && session.element.isConnected &&
        editingTarget() !== session.element) session.element.focus({ preventScroll: true });
    const accepted = await apply(session, text);
    if (target !== session) return false;
    if (accepted) session.pending = null;

    let status = text ? "متن نهایی شد." : "گفتاری تشخیص داده نشد.";
    let kind = text ? "success" : "info";
    if (!accepted) {
      status = "متن نهایی در این فیلد درج نشد.";
      kind = "error";
    }
    finishLocally(message.key, status, kind);
    if (accepted && message.advance && settings.advanceAfterDictation && settings.enabled &&
        editingTarget() === session.element) {
      focusNext(session.element);
    }
    return accepted;
  }

  async function handleMessage(message, session) {
    if (target !== session) return false;
    if (message.command === "preview") {
      session.committed = message.committed;
      await preview(session, message.text);
      return target === session;
    }
    if (message.command === "finish") return finish(session, message);
    if (message.command !== "notice") return false;
    if (message.state === "cancelled") {
      const kept = session.committed;
      if (!session.workspace && kept !== session.text) await apply(session, kept);
      finishLocally(message.key, message.text, "info");
    } else if (message.state === "error") {
      // The live text is all that is left of the speech, so keep it.
      if (session.workspace) {
        if (session.pending?.trim()) showPanel(session.pending, "متن تشخیص‌داده‌شده را کپی کن.");
      } else if (session.pending && await apply(session, session.pending)) {
        session.pending = null;
      }
      finishLocally(message.key, message.text, "error");
    } else {
      iconState = message.state;
      // The recording can also end by itself, for example when the microphone is unplugged.
      if (message.state === "processing" && hold?.key === message.key) hold = null;
      if (message.language) session.language = message.language;
      refreshIcon();
      if (session.workspace && message.state === "recording" && hold) panelHelp.textContent = "در حال ضبط";
      if (session.workspace && message.state === "processing") panelHelp.textContent = "در حال نهایی‌کردن متن…";
      if (message.state === "recording") showRecording();
      else show(message.text, true);
    }
    return true;
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (!extensionAvailable() || message.to !== "page" || sender.id !== chrome.runtime.id) return;
    if (message.command === "workspace-key" && workspaceEditor) {
      if (siteDisabled()) {
        reply(false);
        return;
      }
      const source = `frame:${message.frameId}`;
      if (hold?.latched && ["start", "tap", "double-tap"].includes(message.action)) {
        release();
        reply(false);
      } else if (hold?.latched && message.action === "escape") {
        release(false, true);
        reply(true);
      } else if (message.action === "start") {
        press(source);
        reply(hold?.source === source);
      } else if (message.action === "double-tap") {
        pressLatched(source);
        reply(hold?.source === source);
      } else if (["tap", "escape"].includes(message.action)) {
        reply(false);
      } else if (hold?.source === source) {
        release(false, message.action === "cancel");
        reply(true);
      } else {
        reply(false);
      }
      return;
    }
    if (!target || target.key !== message.key) return;
    const session = target;
    // A ping must be answered even while an edit is in progress.
    const handled = message.command === "ping" ? Promise.resolve(true)
      : enqueue(session, () => handleMessage(message, session));
    void handled.then(reply, error => {
      if (!handleContextError(error)) console.warn("TalkType could not update a field:", error);
      finishLocally(message.key, "درج متن در این فیلد انجام نشد.", "error");
      reply(false);
    });
    return true;
  });
})();
