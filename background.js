import { dictationLanguage, installedModels, languages } from "./models.js";
import { defaultBindingFor, storedHoldKey } from "./key-rules.js";
import { within } from "./deadline.js";
import { isHostDisabled } from "./updates.js";

const offscreenUrl = chrome.runtime.getURL("offscreen.html");
const sites = ["http://*/*", "https://*/*"];
const scriptId = "dictation-field";
let queue = Promise.resolve();
let updateQueue = Promise.resolve();
let activationQueue = Promise.resolve();
let pagePreparation;
let offscreenCreation;
const pendingPreviews = new Map();
const errorTimers = new Map();
const pageTimeoutMs = 5000;

function queueActivation(task) {
  const operation = activationQueue.then(task);
  activationQueue = operation.catch(error => console.error("TalkType activation:", error));
  return operation;
}

function serialize(task) {
  queue = queue.then(task).catch(error => console.error("TalkType:", error));
  return queue;
}

function serializeUpdate(task) {
  updateQueue = updateQueue.then(task).catch(error => console.error("TalkType:", error));
  return updateQueue;
}

function respond(reply, task) {
  serialize(async () => {
    try {
      reply(await task());
    } catch (error) {
      console.error("TalkType:", error);
      reply(false);
    }
  });
  return true;
}

async function offscreenExists() {
  return (await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [offscreenUrl],
  })).length > 0;
}

function audio(command, target, details = {}) {
  return chrome.runtime.sendMessage({ to: "audio", command, target, ...details });
}

function page(target, command, details = {}) {
  return chrome.tabs.sendMessage(target.tabId, {
    to: "page", command, key: target.key, ...details,
  }, { documentId: target.documentId });
}

async function badge(tabId, label, title) {
  if (label !== "!") clearErrorTimer(tabId);
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: label }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: label === "REC" ? "#ad2945" : "#286555" }),
    chrome.action.setTitle({ tabId, title }),
  ]).catch(() => {});
}

function clearErrorTimer(tabId) {
  const timer = errorTimers.get(tabId);
  if (timer !== undefined) {
    clearTimeout(timer);
    errorTimers.delete(tabId);
  }
}

const fieldScript = {
  id: scriptId, matches: sites, js: ["field.js"], runAt: "document_idle",
  allFrames: true, matchOriginAsFallback: true,
};

async function preparePages() {
  if (!await chrome.permissions.contains({ origins: sites })) return;
  const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  if (!registered) {
    await chrome.scripting.registerContentScripts([fieldScript]);
  } else if (!registered.allFrames || !registered.matchOriginAsFallback) {
    await chrome.scripting.updateContentScripts([fieldScript]);
  }

  const tabs = await chrome.tabs.query({ url: sites, discarded: false });
  for (const { id } of tabs) {
    if (id === undefined) continue;
    void chrome.scripting.executeScript({
      target: { tabId: id, allFrames: true }, files: fieldScript.js,
    }).catch(() => {});
  }
}

function schedulePages() {
  if (pagePreparation) return;
  pagePreparation = preparePages()
    .catch(error => console.error("TalkType page setup:", error))
    .finally(() => { pagePreparation = undefined; });
}

async function setToolbarIcon(enabled) {
  const name = enabled ? "mic" : "mic-off";
  await chrome.action.setIcon({ path: {
    16: `assets/${name}-16.png`, 32: `assets/${name}-32.png`,
  } });
}

function ensureOffscreen() {
  offscreenCreation ??= (async () => {
    if (await offscreenExists()) return;
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA", "WORKERS"],
      justification: "Capture microphone audio for local Persian speech recognition while dictation is on.",
    });
  })().finally(() => { offscreenCreation = undefined; });
  return offscreenCreation;
}

async function microphonePermission() {
  await ensureOffscreen();
  return audio("microphone-permission");
}

async function completeActivation() {
  const { enabled, activationPending } = await chrome.storage.local.get(["enabled", "activationPending"]);
  if (enabled) return true;
  if (!activationPending || !await chrome.permissions.contains({ origins: sites })) return false;
  if (!(await chrome.storage.local.get("activationPending")).activationPending) return false;
  await chrome.storage.local.set({ enabled: true, activationPending: false, needsMicrophone: false });
  return true;
}

async function resumeActivation() {
  const { activationPending } = await chrome.storage.local.get("activationPending");
  if (!activationPending || !await chrome.permissions.contains({ origins: sites })) return;
  const permission = await within(microphonePermission().catch(() => null), 3000, null);
  if (permission === "granted") {
    await completeActivation();
  } else if (permission && (await chrome.storage.local.get("activationPending")).activationPending) {
    await chrome.storage.local.set({ needsMicrophone: true });
  }
}

async function start(target, tab) {
  const { enabled = false, disabledHosts = [], ...languageSettings } =
    await chrome.storage.local.get(["enabled", "disabledLanguages", "dictationLanguage", "disabledHosts"]);
  if (!enabled || !tab.active || isHostDisabled(tab.url, disabledHosts)) return false;
  await ensureOffscreen();
  const [freshSettings, freshTab] = await Promise.all([
    chrome.storage.local.get(["enabled", "disabledHosts"]),
    chrome.tabs.get(target.tabId).catch(() => null),
  ]);
  if (!freshSettings.enabled || !freshTab?.active || isHostDisabled(freshTab.url, freshSettings.disabledHosts)) {
    return false;
  }
  if (await audio("state")) return "busy";
  return Boolean(await audio("start", target, { languageSettings }));
}

async function update({ target, state, text, committed, needsPermission, advance, language }) {
  if (state === "preview") {
    // A frozen tab may never answer. It must not hold up the queue or end the dictation.
    const accepted = await within(page(target, "preview", { text, committed }).catch(() => false), pageTimeoutMs, true);
    if (!accepted && await offscreenExists()) await audio("cancel", target);
    return;
  }
  if (state === "result") {
    const tab = await chrome.tabs.get(target.tabId).catch(() => null);
    const accepted = await within(
      page(target, "finish", { text, advance: advance && tab?.active }).catch(() => false), pageTimeoutMs, false);
    await badge(target.tabId, "", accepted ? "TalkType" : "فیلد یا محل نشانگر تغییر کرده است.");
    return;
  }

  if (needsPermission) await chrome.storage.local.set({ enabled: false, activationPending: true, needsMicrophone: true });
  const label = { recording: "REC", loading: "…", processing: "…", error: "!" }[state] ?? "";
  await badge(target.tabId, label, text);
  if (state === "error") {
    clearErrorTimer(target.tabId);
    const timer = setTimeout(() => {
      errorTimers.delete(target.tabId);
      void clearError(target.tabId);
    }, 8000);
    errorTimers.set(target.tabId, timer);
  }
  await within(page(target, "notice", { state, text, language }).catch(() => {}), pageTimeoutMs);
}

async function clearError(tabId) {
  const label = await chrome.action.getBadgeText({ tabId }).catch(() => "");
  if (label === "!") await badge(tabId, "", "TalkType");
}

function receiveUpdate(message) {
  const key = message.target?.key;
  if (message.state !== "preview") {
    if (key !== undefined && ["result", "cancelled", "error"].includes(message.state)) {
      pendingPreviews.delete(key);
    }
    serializeUpdate(() => update(message));
    return;
  }
  if (key === undefined) return;
  // Each preview holds the whole text, so a slow page only needs the newest one per session.
  const waiting = pendingPreviews.has(key);
  pendingPreviews.set(key, message);
  if (waiting) return;
  serializeUpdate(() => {
    const latest = pendingPreviews.get(key);
    pendingPreviews.delete(key);
    if (!latest) return;
    return update(latest);
  });
}

async function cancelIf(predicate) {
  if (!await offscreenExists()) return;
  const running = await audio("state");
  if (running && predicate(running.target)) await audio("cancel", running.target);
}

async function cancelIfPageGone(tabId) {
  if (!await offscreenExists()) return;
  const running = await audio("state");
  if (running?.target.tabId !== tabId) return;
  // Same-document URL changes also report "loading"; only a replaced document ends the dictation.
  const alive = await within(page(running.target, "ping").catch(() => false), 1500, true);
  if (!alive) await audio("cancel", running.target);
}

chrome.runtime.onInstalled.addListener(() => serialize(async () => {
  const { os } = await chrome.runtime.getPlatformInfo();
  const saved = await chrome.storage.local.get(["holdCode", "holdLabel", "enabled"]);
  const binding = storedHoldKey(saved, defaultBindingFor(os));
  if (saved.holdCode && (binding.holdCode !== saved.holdCode || binding.holdLabel !== saved.holdLabel)) {
    await chrome.storage.local.set(binding);
  }
  await setToolbarIcon(Boolean(saved.enabled));
  if (saved.enabled) schedulePages();
  else void queueActivation(resumeActivation);
}));
chrome.runtime.onStartup.addListener(() => serialize(async () => {
  const { enabled } = await chrome.storage.local.get("enabled");
  await setToolbarIcon(Boolean(enabled));
  if (enabled) schedulePages();
  else void queueActivation(resumeActivation);
}));
chrome.permissions.onAdded.addListener(({ origins }) => {
  if (origins?.length) void queueActivation(resumeActivation);
});
chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (!origins?.length) return;
  serialize(async () => {
    if (!await chrome.permissions.contains({ origins: sites })) {
      await chrome.storage.local.set({ enabled: false, activationPending: false });
    }
  });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.activationPending?.newValue) void queueActivation(resumeActivation);
  if (changes.disabledHosts) {
    const disabledHosts = Array.isArray(changes.disabledHosts.newValue) ? changes.disabledHosts.newValue : [];
    if (disabledHosts.length) {
      serialize(async () => {
        if (!await offscreenExists()) return;
        const running = await audio("state");
        if (!running) return;
        const tab = await chrome.tabs.get(running.target.tabId).catch(() => null);
        if (tab && isHostDisabled(tab.url, disabledHosts)) await audio("cancel", running.target);
      });
    }
  }
  if (changes.enabled) {
    const enabled = Boolean(changes.enabled.newValue);
    void setToolbarIcon(enabled).catch(error => console.error("TalkType toolbar:", error));
    if (enabled) schedulePages();
    else serialize(async () => {
      await cancelIf(() => true);
      if (await offscreenExists()) await audio("unload");
    });
  }
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  serialize(() => cancelIf(target => !target.continuous && target.windowId === windowId && target.tabId !== tabId));
});
chrome.tabs.onRemoved.addListener(tabId => {
  serialize(() => cancelIf(target => target.tabId === tabId));
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status) serialize(() => cancelIfPageGone(tabId));
});
chrome.windows.onFocusChanged.addListener(windowId => {
  serialize(() => cancelIf(target => !target.continuous && target.windowId !== windowId));
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.to !== "background" || sender.id !== chrome.runtime.id) return;
  if (sender.url === offscreenUrl) {
    if (message.command === "models-changed") {
      void chrome.storage.local.set({ modelRevision: crypto.randomUUID() }).catch(console.error);
      return;
    }
    receiveUpdate(message);
    return;
  }
  if (sender.url === chrome.runtime.getURL("popup.html")) {
    if (["model-state", "download-model", "remove-model"].includes(message.command)) {
      void (async () => {
        if (message.command === "model-state" && !await offscreenExists()) return null;
        await ensureOffscreen();
        return audio(message.command, null, { language: message.language });
      })().then(reply, () => reply(false));
      return true;
    }
    if (message.command === "activate") {
      void queueActivation(completeActivation).then(reply, () => reply(false));
      return true;
    }
    return;
  }

  if (message.command === "current-language" && sender.tab && sender.documentId) {
    void Promise.all([
      installedModels(), chrome.storage.local.get(["disabledLanguages", "dictationLanguage"]),
    ]).then(([installed, settings]) => {
      const code = dictationLanguage(installed, settings);
      reply(code ? { code, label: languages[code].label } : null);
    }, () => reply(null));
    return true;
  }

  if (message.command === "workspace-context" || message.command === "workspace-key") {
    const url = sender.tab?.url;
    let senderOrigin = "";
    try { senderOrigin = sender.origin || (sender.url ? new URL(sender.url).origin : ""); } catch {}
    const valid = sender.frameId > 0 &&
      senderOrigin === "https://docs.google.com" &&
      /^https:\/\/docs\.google\.com\/(?:document|spreadsheets|presentation|drawings)\/(?:u\/\d+\/)?d\/[^/]+/.test(url ?? "");
    if (message.command === "workspace-context" || !valid || !sender.tab.active ||
        !["start", "stop", "cancel", "tap", "double-tap", "escape"].includes(message.action)) {
      reply(valid && message.command === "workspace-context");
      return;
    }
    void chrome.tabs.sendMessage(sender.tab.id, {
      to: "page", command: "workspace-key", frameId: sender.frameId, action: message.action,
    }, { frameId: 0 }).then(reply, () => reply(false));
    return true;
  }
  if (!sender.tab || !sender.documentId || typeof message.key !== "string") return;
  const target = {
    tabId: sender.tab.id, windowId: sender.tab.windowId, documentId: sender.documentId, key: message.key,
    continuous: message.continuous === true,
  };
  if (message.command === "start") {
    return respond(reply, () => start(target, sender.tab));
  }
  if (["stop", "cancel", "latch"].includes(message.command)) {
    return respond(reply, async () => await offscreenExists() &&
      Boolean(await audio(message.command, target, { advance: message.advance === true })));
  }
});
