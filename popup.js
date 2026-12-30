import { activeLanguages, dictationLanguage, installedModels, languages } from "./models.js";
import { files } from "./model-files.js";
import { classifyKey, defaultBindingFor, pickerText, storedHoldKey } from "./key-rules.js";
import { within } from "./deadline.js";
import {
  ENGINE_LICENSE_URL,
  REPO_URL,
  checkForUpdates,
  describeUpdateError,
  isHostDisabled,
  normalizeHost,
  safeRepoUrl,
} from "./updates.js";

const enabled = document.querySelector("#enabled");
const showFieldIcon = document.querySelector("#show-field-icon");
const siteDisabledRow = document.querySelector("#site-disabled-row");
const siteDisabled = document.querySelector("#site-disabled");
const currentSiteLabel = document.querySelector("#current-site-label");
const clearDisabledSites = document.querySelector("#clear-disabled-sites");
const advance = document.querySelector("#advance");
const checkUpdatesBtn = document.querySelector("#check-updates");
const updateStatusRow = document.querySelector("#update-status-row");
const updateStatusText = document.querySelector("#update-status-text");
const updateLink = document.querySelector("#update-link");
const repoLink = document.querySelector("#repo-link");
const engineLicenseLink = document.querySelector("#engine-license-link");
const key = document.querySelector("#key");
const keyCard = document.querySelector("#key-card");
const pick = document.querySelector("#pick");
const reset = document.querySelector("#reset");
const keyHelp = document.querySelector("#key-help");
const statusBanner = document.querySelector("#status-banner");
const bannerIcon = document.querySelector("#banner-icon");
const status = document.querySelector("#status");
const statusDismiss = document.querySelector("#status-dismiss");
const statePill = document.querySelector("#state-pill");
const statePillText = document.querySelector("#state-pill-text");
const logoWrap = document.querySelector("#logo-wrap");
const micHelp = document.querySelector("#mic-help");
const copySettings = document.querySelector("#copy-settings");
const settingsAddress = document.querySelector("#settings-address");
const onboardingNote = document.querySelector("#onboarding-note");
const versionLabel = document.querySelector("#version-label");
const themeName = document.querySelector("#theme-name");
const themeTiles = [...document.querySelectorAll("[data-theme-value]")];

const themeMeta = {
  aurora: "شفق",
  sand: "سند",
  sage: "یشمی",
  obsidian: "ابسیدین",
  plum: "مخملی",
};
const legacyThemeMap = {
  ocean: "aurora",
  sunset: "sand",
  emerald: "sage",
  lavender: "plum",
  midnight: "obsidian",
};
function normalizeTheme(name) {
  if (Object.hasOwn(themeMeta, name)) return name;
  if (Object.hasOwn(legacyThemeMap, name)) return legacyThemeMap[name];
  return "aurora";
}

const bannerSvg = {
  info: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M12 16v-4M12 8h.01"/></svg>',
  success: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="m8.5 12.2 2.4 2.4 4.8-5.1"/></svg>',
  warning: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 16.5h.01"/><path d="m10.3 4-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3l-8-14a2 2 0 0 0-3.4 0Z"/></svg>',
  error: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="m15 9-6 6M9 9l6 6"/></svg>',
};

const sites = ["http://*/*", "https://*/*"];
const { os } = await chrome.runtime.getPlatformInfo();
const defaultHoldKey = defaultBindingFor(os);
const defaults = {
  enabled: false,
  ...defaultHoldKey,
  advanceAfterDictation: false,
  showFieldIcon: true,
  disabledHosts: [],
  lastUpdateCheck: null,
  activationPending: false,
  needsMicrophone: false,
  theme: "aurora",
};
const origin = chrome.runtime.getURL("").replace(/\/$/, "");
const microphoneSettings = "chrome://settings/content/siteDetails?site=" + encodeURIComponent(origin);

let choosing = false;
let saving = false;
let candidate;
const pressed = new Set();

keyHelp.textContent = pickerText.instruction;
let currentVersion = "0.8.1";
try {
  const version = chrome.runtime.getManifest?.().version;
  if (version) {
    currentVersion = version;
    versionLabel.textContent = `v${version}`;
  }
} catch {}
repoLink.href = REPO_URL;
engineLicenseLink.href = ENGINE_LICENSE_URL;

function applyTheme(name) {
  const theme = normalizeTheme(name);
  document.documentElement.dataset.theme = theme;
  themeName.textContent = themeMeta[theme];
  for (const button of themeTiles) {
    button.setAttribute("aria-pressed", String(button.dataset.themeValue === theme));
  }
}

for (const button of themeTiles) {
  button.addEventListener("click", () => {
    const theme = normalizeTheme(button.dataset.themeValue);
    applyTheme(theme);
    void chrome.storage.local.set({ theme }).catch(() => {
      showStatus("ذخیرهٔ پوسته انجام نشد.", "error");
    });
  });
}

function showStatus(text, kind = "info") {
  if (!text) {
    status.textContent = "";
    statusBanner.hidden = true;
    return;
  }
  statusBanner.dataset.kind = kind;
  bannerIcon.innerHTML = bannerSvg[kind] ?? bannerSvg.info;
  status.textContent = text;
  statusBanner.hidden = false;
}

statusDismiss.addEventListener("click", () => showStatus(""));

function updateStatePill(state, label) {
  statePill.dataset.state = state;
  statePillText.textContent = label;
  logoWrap.classList.toggle("is-active", state === "on");
}

function background(command) {
  return chrome.runtime.sendMessage({ to: "background", command });
}

function microphoneGrant() {
  return within(navigator.permissions.query({ name: "microphone" }).catch(() => null), 1500, null);
}

async function microphoneAccess() {
  const grant = await microphoneGrant();
  if (grant?.state === "granted" || grant?.state === "denied") return grant.state;

  try {
    return await within(navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
      stream.getTracks().forEach(track => track.stop());
      return "granted";
    }), 5000, "needs-settings");
  } catch (error) {
    if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") return "no-device";
    if (error.name === "NotReadableError" || error.name === "TrackStartError") return "device-busy";
    if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") return "needs-settings";
    throw error;
  }
}

function showMicrophoneHelp() {
  updateStatePill("pending", "نیاز به مجوز");
  showStatus("Chrome برای میکروفون به یک تأیید اولیه نیاز دارد.", "warning");
  micHelp.hidden = false;
}

async function showReadyMessage() {
  const installed = await installedModels().catch(() => []);
  if (installed.length) {
    showStatus("آماده است. داخل یک فیلد کلیک کن و دیکته را شروع کن.", "success");
  } else {
    modelSettings.open = true;
    showStatus("دیکته فعال شد. برای شروع، یک مدل زبان از بخش پایین دانلود کن.", "warning");
  }
}

async function completeActivation() {
  const result = await within(background("activate").catch(() => false), 4000, null);
  const saved = await chrome.storage.local.get("enabled");
  enabled.checked = Boolean(result || saved.enabled);
  if (enabled.checked) {
    updateStatePill("on", "فعال");
    await showReadyMessage();
  } else if (result === null) {
    updateStatePill("pending", "در انتظار");
    showStatus("مجوز ثبت شد. فعال‌سازی در پس‌زمینه ادامه دارد.", "info");
  } else {
    updateStatePill("error", "خطا");
    showStatus("فعال‌کردن دیکته انجام نشد. دوباره امتحان کن.", "error");
  }
}

const saved = await chrome.storage.local.get(defaults);
applyTheme(saved.theme);
advance.checked = saved.advanceAfterDictation;
showFieldIcon.checked = saved.showFieldIcon !== false;
key.textContent = storedHoldKey(saved, defaultHoldKey).holdLabel;
enabled.checked = saved.enabled && await chrome.permissions.contains({ origins: sites });
enabled.disabled = false;

let activeHost = "";
let disabledHosts = Array.isArray(saved.disabledHosts) ? saved.disabledHosts : [];

function syncSitePill() {
  if (!enabled.checked) {
    updateStatePill("off", "غیرفعال");
  } else if (activeHost && isHostDisabled(activeHost, disabledHosts)) {
    updateStatePill("off", "غیرفعال در این سایت");
  } else {
    updateStatePill("on", "فعال");
  }
}

const toPersianDigits = value => String(value).replace(/\d/g, d => "۰۱۲۳۴۵۶۷۸۹"[d]);

function renderDisabledSites() {
  const count = disabledHosts.length;
  clearDisabledSites.hidden = count === 0;
  if (count > 0) {
    clearDisabledSites.textContent = `فعال‌سازی همهٔ سایت‌ها (${toPersianDigits(count)})`;
  }
  if (activeHost) {
    siteDisabledRow.hidden = false;
    currentSiteLabel.textContent = activeHost;
    siteDisabled.checked = isHostDisabled(activeHost, disabledHosts);
  } else {
    siteDisabledRow.hidden = true;
  }
}

async function detectActiveHost() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeHost = normalizeHost(tab?.url);
  } catch {
    activeHost = "";
  }
  renderDisabledSites();
  syncSitePill();
}

function renderUpdateResult(result) {
  if (!result) {
    updateStatusRow.hidden = true;
    updateLink.hidden = true;
    return;
  }
  updateStatusRow.hidden = false;
  if (result.status === "update-available") {
    updateStatusRow.dataset.kind = "warning";
    updateStatusText.textContent = `نسخهٔ جدید موجود است: v${result.latestVersion}`;
    updateLink.href = safeRepoUrl(result.url);
    updateLink.hidden = false;
  } else if (result.status === "up-to-date") {
    updateStatusRow.dataset.kind = "success";
    updateStatusText.textContent = `به‌روز است (v${currentVersion}).`;
    updateLink.hidden = true;
  } else if (result.status === "ahead") {
    updateStatusRow.dataset.kind = "info";
    updateStatusText.textContent = `نسخهٔ فعلی (v${currentVersion}) جدیدتر از انتشار GitHub است.`;
    updateLink.hidden = true;
  } else {
    updateStatusRow.hidden = true;
    updateLink.hidden = true;
  }
}

syncSitePill();
renderDisabledSites();
if (saved.lastUpdateCheck) renderUpdateResult(saved.lastUpdateCheck);
void detectActiveHost();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.theme) applyTheme(changes.theme.newValue);
  if (changes.showFieldIcon) showFieldIcon.checked = changes.showFieldIcon.newValue !== false;
  if (changes.disabledHosts) {
    disabledHosts = Array.isArray(changes.disabledHosts.newValue) ? changes.disabledHosts.newValue : [];
    renderDisabledSites();
    syncSitePill();
  }
  if (!changes.enabled) return;
  enabled.checked = Boolean(changes.enabled.newValue);
  if (enabled.checked) {
    enabled.disabled = false;
    syncSitePill();
    micHelp.hidden = true;
    void showReadyMessage();
  } else {
    syncSitePill();
  }
});

if (saved.activationPending && !enabled.checked) {
  updateStatePill("pending", "در انتظار");
  void microphoneGrant().then(grant => {
    if (grant?.state === "granted") return completeActivation();
    if (saved.needsMicrophone && !enabled.checked) showMicrophoneHelp();
  }).catch(error => {
    console.error("TalkType activation:", error);
    updateStatePill("error", "خطا");
    showStatus("بررسی وضعیت فعال‌سازی انجام نشد.", "error");
  });
}

enabled.addEventListener("change", async () => {
  const requested = enabled.checked;
  enabled.disabled = true;
  micHelp.hidden = true;
  try {
    if (!requested) {
      await chrome.storage.local.set({ enabled: false, activationPending: false, needsMicrophone: false });
      updateStatePill("off", "غیرفعال");
      showStatus("");
      return;
    }
    updateStatePill("pending", "در حال بررسی…");
    showStatus("در حال بررسی مجوزها…", "info");
    // Record the user's intent before Chrome can close this popup to ask for consent.
    const saveIntent = chrome.storage.local.set({ activationPending: true, needsMicrophone: false });
    const requestSites = chrome.permissions.request({ origins: sites });
    const permission = await within(Promise.all([saveIntent, requestSites]), 9000, null);
    if (!permission && !await chrome.permissions.contains({ origins: sites })) {
      enabled.checked = false;
      updateStatePill("pending", "در انتظار");
      showStatus("پس از تأیید مجوز Chrome، فعال‌سازی ادامه پیدا می‌کند.", "info");
      return;
    }
    if (permission && !permission[1]) {
      await chrome.storage.local.set({ activationPending: false });
      enabled.checked = false;
      updateStatePill("off", "غیرفعال");
      showStatus("برای فعال‌کردن دیکته، دسترسی به صفحات را در Chrome تأیید کن.", "warning");
      return;
    }
    const microphone = await microphoneAccess();
    if ((await chrome.storage.local.get("enabled")).enabled) {
      enabled.checked = true;
      updateStatePill("on", "فعال");
      await showReadyMessage();
      return;
    }
    if (microphone !== "granted") {
      enabled.checked = false;
      if (microphone === "no-device") {
        updateStatePill("error", "بدون میکروفون");
        showStatus("میکروفونی پیدا نشد. آن را وصل کن و دوباره سوییچ را بزن.", "error");
      } else if (microphone === "device-busy") {
        updateStatePill("error", "میکروفون مشغول");
        showStatus("میکروفون توسط برنامهٔ دیگری اشغال است یا در دسترس نیست.", "error");
      } else {
        await chrome.storage.local.set({ needsMicrophone: true });
        showMicrophoneHelp();
      }
      return;
    }
    await completeActivation();
  } catch (error) {
    console.error(error);
    enabled.checked = false;
    updateStatePill("error", "خطا");
    showStatus("فعال‌کردن دیکته انجام نشد. دسترسی Chrome به میکروفون سیستم را بررسی کن.", "error");
  } finally {
    enabled.disabled = false;
  }
});

let copyResetTimer;
copySettings.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(microphoneSettings);
    copySettings.textContent = "نشانی کپی شد";
    clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      copySettings.textContent = "کپی نشانی تنظیمات میکروفون";
    }, 2400);
  } catch {
    settingsAddress.value = microphoneSettings;
    settingsAddress.hidden = false;
    settingsAddress.select();
    showStatus("نشانی انتخاب شد. با کلید کپی آن را بردار.", "info");
  }
});

showFieldIcon.addEventListener("change", () => {
  const show = showFieldIcon.checked;
  void chrome.storage.local.set({ showFieldIcon: show }).then(() => {
    showStatus(show
      ? "دکمه کنار فیلدهای متنی نمایش داده می‌شود."
      : "دکمهٔ کنار فیلدها پنهان شد. با کلید دیکته کار کن.", "info");
  }).catch(() => {
    showFieldIcon.checked = !show;
    showStatus("ذخیرهٔ تنظیم نمایش دکمه انجام نشد.", "error");
  });
});

siteDisabled.addEventListener("change", () => {
  if (!activeHost) return;
  const shouldDisable = siteDisabled.checked;
  const previous = [...disabledHosts];
  const next = new Set(previous.map(normalizeHost).filter(Boolean));
  if (shouldDisable) next.add(activeHost);
  else next.delete(activeHost);
  disabledHosts = [...next];
  syncSitePill();
  void chrome.storage.local.set({ disabledHosts }).then(() => {
    renderDisabledSites();
    showStatus(shouldDisable
      ? `TalkType روی ${activeHost} غیرفعال شد.`
      : `TalkType روی ${activeHost} دوباره فعال شد.`, "info");
  }).catch(() => {
    disabledHosts = previous;
    renderDisabledSites();
    syncSitePill();
    showStatus("ذخیرهٔ تنظیم این سایت انجام نشد.", "error");
  });
});

clearDisabledSites.addEventListener("click", () => {
  const previous = [...disabledHosts];
  disabledHosts = [];
  syncSitePill();
  void chrome.storage.local.set({ disabledHosts: [] }).then(() => {
    renderDisabledSites();
    showStatus("TalkType روی تمام سایت‌ها دوباره فعال شد.", "success");
  }).catch(() => {
    disabledHosts = previous;
    renderDisabledSites();
    syncSitePill();
    showStatus("به‌روزرسانی لیست سایت‌ها انجام نشد.", "error");
  });
});

checkUpdatesBtn.addEventListener("click", async () => {
  checkUpdatesBtn.disabled = true;
  checkUpdatesBtn.textContent = "در حال بررسی…";
  updateStatusRow.hidden = false;
  updateStatusRow.dataset.kind = "info";
  updateStatusText.textContent = "در حال بررسی آخرین نسخه در GitHub…";
  updateLink.hidden = true;
  try {
    const result = await checkForUpdates(currentVersion);
    renderUpdateResult(result);
    void chrome.storage.local.set({ lastUpdateCheck: result }).catch(() => {});
  } catch (error) {
    console.error("TalkType update check:", error);
    updateStatusRow.hidden = false;
    updateStatusRow.dataset.kind = "error";
    updateStatusText.textContent = describeUpdateError(error);
    updateLink.hidden = true;
  } finally {
    checkUpdatesBtn.disabled = false;
    checkUpdatesBtn.textContent = "بررسی آپدیت";
  }
});

advance.addEventListener("change", () => {
  void chrome.storage.local.set({ advanceAfterDictation: advance.checked }).catch(() => {
    advance.checked = !advance.checked;
    showStatus("ذخیرهٔ تنظیم جابه‌جایی انجام نشد.", "error");
  });
});

function setChoosing(value) {
  choosing = value;
  candidate = null;
  pressed.clear();
  pick.textContent = choosing ? "انصراف" : "تغییر";
  keyCard.classList.toggle("is-choosing", choosing);
  keyHelp.hidden = !choosing;
  if (!choosing) showStatus("");
}

async function saveBinding(binding) {
  saving = true;
  try {
    await chrome.storage.local.set(binding);
    setChoosing(false);
    key.textContent = binding.holdLabel;
    showStatus("کلید ذخیره شد. برای استفاده، همان کلید را نگه دار.", "success");
  } catch (error) {
    console.error(error);
    showStatus("ذخیرهٔ کلید انجام نشد. دوباره امتحان کن.", "error");
  } finally {
    saving = false;
  }
}

pick.addEventListener("click", () => {
  if (saving) return;
  setChoosing(!choosing);
  if (choosing) pick.blur();
});
reset.addEventListener("click", () => {
  if (!saving) void saveBinding(defaultHoldKey);
});

window.addEventListener("keydown", event => {
  if (!choosing || saving || !event.isTrusted) return;
  const result = classifyKey(event);
  if (!result.error || ["english", "letter"].includes(result.error)) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  if (event.repeat) return;
  if (event.code === "Escape") {
    setChoosing(false);
    showStatus(pickerText.reserved, "warning");
    return;
  }

  pressed.add(event.code);
  if (pressed.size > 1 || result.error) {
    candidate = null;
    showStatus(pickerText[pressed.size > 1 ? "combination" : result.error], "warning");
    return;
  }
  candidate = result;
  showStatus("کلید را رها کن تا ذخیره شود.", "info");
}, true);

window.addEventListener("keyup", event => {
  if (!choosing || saving || !event.isTrusted) return;
  pressed.delete(event.code);
  if (pressed.size !== 0 || candidate?.holdCode !== event.code) return;
  const released = classifyKey(event);
  if (released.error) {
    candidate = null;
    showStatus(pickerText[released.error], "warning");
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  void saveBinding(candidate);
}, true);

window.addEventListener("blur", () => {
  candidate = null;
  pressed.clear();
  if (choosing) showStatus("");
});

const modelSettings = document.querySelector("#model-settings");
const modelList = document.querySelector("#model-list");
const modelStatus = document.querySelector("#model-status");
const modelCountBadge = document.querySelector("#model-count-badge");
const modelRows = new Map();
const languageRow = document.querySelector("#dictation-language-row");
const languagePicker = document.querySelector("#dictation-language");
const languageHint = document.querySelector("#language-hint");
let languageWrites = Promise.resolve();

function showModelStatus(text) {
  modelStatus.textContent = text || "";
  modelStatus.hidden = !text;
}

function saveLanguageSettings(task) {
  languageWrites = languageWrites.then(task).catch(() => {
    showModelStatus("ذخیرهٔ تنظیم زبان انجام نشد.");
  }).then(() => refreshModels());
}

languagePicker.addEventListener("change", () => {
  const selected = languagePicker.value;
  saveLanguageSettings(() => chrome.storage.local.set({ dictationLanguage: selected }));
});

for (const [language, { label, file }] of Object.entries(languages)) {
  const row = document.createElement("div");
  row.className = "model-row";

  const top = document.createElement("div");
  top.className = "model-row-top";

  const meta = document.createElement("div");
  meta.className = "model-meta";

  const chip = document.createElement("span");
  chip.className = "lang-chip";
  chip.textContent = language.toUpperCase();
  chip.setAttribute("aria-hidden", "true");

  const textWrap = document.createElement("div");
  textWrap.className = "model-text";
  const name = document.createElement("span");
  name.className = "model-name";
  name.textContent = label;
  const size = document.createElement("span");
  size.className = "model-size";
  size.textContent = `${(files[file].size / 1e6).toFixed(1)} MB`;
  textWrap.append(name, size);
  meta.append(chip, textWrap);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-soft";
  button.disabled = true;

  const actions = document.createElement("div");
  actions.className = "model-actions";
  const toggleLabel = document.createElement("label");
  toggleLabel.hidden = true;
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.className = "switch";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-label", `فعال‌بودن زبان ${label}`);
  toggleLabel.append(toggle);
  toggle.addEventListener("change", () => {
    const checked = toggle.checked;
    saveLanguageSettings(async () => {
      const savedData = await chrome.storage.local.get("disabledLanguages");
      const disabled = new Set(Array.isArray(savedData.disabledLanguages) ? savedData.disabledLanguages : []);
      if (checked) disabled.delete(language);
      else disabled.add(language);
      await chrome.storage.local.set({ disabledLanguages: [...disabled] });
    });
  });
  actions.append(toggleLabel, button);
  top.append(meta, actions);

  const progressTrack = document.createElement("div");
  progressTrack.className = "progress-track";
  progressTrack.hidden = true;
  const progressFill = document.createElement("div");
  progressFill.className = "progress-fill";
  progressTrack.append(progressFill);

  row.append(top, progressTrack);
  modelList.append(row);
  modelRows.set(language, { row, button, toggle, toggleLabel, progressTrack, progressFill });

  button.onclick = async () => {
    button.disabled = true;
    showModelStatus("");
    try {
      const command = button.dataset.installed === "true" ? "remove-model" : "download-model";
      if (!await chrome.runtime.sendMessage({ to: "background", command, language })) {
        showModelStatus("منتظر پایان عملیات مدل بمان و دوباره امتحان کن.");
      }
    } catch {
      showModelStatus("عملیات مدل انجام نشد. دوباره تلاش کن.");
    }
    await refreshModels();
  };
}

function renderJobProgress(job) {
  for (const [code, { row, button, progressTrack, progressFill }] of modelRows) {
    const ready = button.dataset.installed === "true";
    const isJob = job?.language === code;
    const isDownloading = isJob && job.command === "download-model";
    row.classList.toggle("is-busy", isJob);
    button.className = ready ? "btn btn-danger-ghost" : "btn btn-soft";
    button.textContent = isJob
      ? (isDownloading ? `${toPersianDigits(job.percent)}٪` : "در حال حذف…")
      : (ready ? "حذف" : "دانلود");
    button.disabled = Boolean(job);
    progressTrack.hidden = !isDownloading;
    if (isDownloading) progressFill.style.width = `${Math.max(2, Math.min(100, job.percent))}%`;
  }
}

let modelRefresh = 0;
async function refreshModels(initial = false) {
  const revision = ++modelRefresh;
  try {
    const [installed, job, preferences] = await Promise.all([
      installedModels(),
      chrome.runtime.sendMessage({ to: "background", command: "model-state" }),
      chrome.storage.local.get(["disabledLanguages", "dictationLanguage"]),
    ]);
    if (revision !== modelRefresh) return;
    const active = activeLanguages(installed, preferences);
    const selected = dictationLanguage(installed, preferences);
    if (initial && (!installed.length || !selected)) modelSettings.open = true;
    onboardingNote.hidden = installed.length > 0;

    modelCountBadge.textContent = installed.length
      ? `${toPersianDigits(installed.length)} نصب‌شده`
      : "نصب نشده";

    languageRow.hidden = active.length < 2;
    const previousOptions = [...languagePicker.options].slice(1).map(option => option.value);
    if (previousOptions.join(",") !== active.join(",")) {
      languagePicker.replaceChildren(new Option("انتخاب زبان", ""));
      for (const code of active) languagePicker.add(new Option(languages[code].label, code));
    }
    languagePicker.value = selected ?? "";

    const hint = selected ? `زبان فعلی دیکته: ${languages[selected].label}`
      : active.length ? "یک زبان برای شروع دیکته انتخاب کن."
      : installed.length ? "یکی از مدل‌های نصب‌شده را روشن کن." : "";
    languageHint.textContent = hint;
    languageHint.hidden = !hint;

    for (const [code, { button, toggle, toggleLabel }] of modelRows) {
      const ready = installed.includes(code);
      toggleLabel.hidden = !ready;
      toggle.checked = active.includes(code);
      button.dataset.installed = String(ready);
    }
    renderJobProgress(job);
  } catch {
    showModelStatus("خواندن وضعیت مدل‌ها انجام نشد.");
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || message.to !== "model-popup") return;
  if (message.error) showModelStatus(message.error);
  if (message.job) renderJobProgress(message.job);
  else void refreshModels();
});
void refreshModels(true);
