import { activeLanguages, dictationLanguage, installedModels, languages } from "./models.js";
import { files } from "./model-files.js";
import { classifyKey, defaultBindingFor, pickerText, storedHoldKey } from "./key-rules.js";
import { within } from "./deadline.js";

const enabled = document.querySelector("#enabled");
const advance = document.querySelector("#advance");
const key = document.querySelector("#key");
const pick = document.querySelector("#pick");
const reset = document.querySelector("#reset");
const keyHelp = document.querySelector("#key-help");
const status = document.querySelector("#status");
const micHelp = document.querySelector("#mic-help");
const copySettings = document.querySelector("#copy-settings");
const settingsAddress = document.querySelector("#settings-address");
const sites = ["http://*/*", "https://*/*"];
const { os } = await chrome.runtime.getPlatformInfo();
const defaultHoldKey = defaultBindingFor(os);
const defaults = { enabled: false, ...defaultHoldKey, advanceAfterDictation: false, activationPending: false, needsMicrophone: false };
const origin = chrome.runtime.getURL("").replace(/\/$/, "");
const microphoneSettings = "chrome://settings/content/siteDetails?site=" + encodeURIComponent(origin);
let choosing = false;
let saving = false;
let candidate;
const pressed = new Set();
keyHelp.textContent = pickerText.instruction;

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
    if (error.name === "NotFoundError") return "no-device";
    if (error.name === "NotAllowedError") return "needs-settings";
    throw error;
  }
}

function showMicrophoneHelp() {
  status.textContent = "Chrome برای میکروفون به یک تأیید اولیه نیاز دارد.";
  micHelp.hidden = false;
}

async function completeActivation() {
  const result = await within(background("activate").catch(() => false), 4000, null);
  const saved = await chrome.storage.local.get("enabled");
  enabled.checked = Boolean(result || saved.enabled);
  if (enabled.checked) status.textContent = "آماده است. داخل یک فیلد کلیک کن و دیکته را شروع کن.";
  else if (result === null) status.textContent = "مجوز ثبت شد. فعال‌سازی در پس‌زمینه ادامه دارد.";
  else status.textContent = "فعال‌کردن دیکته انجام نشد. دوباره امتحان کن.";
}

const saved = await chrome.storage.local.get(defaults);
advance.checked = saved.advanceAfterDictation;
key.textContent = storedHoldKey(saved, defaultHoldKey).holdLabel;
enabled.checked = saved.enabled && await chrome.permissions.contains({ origins: sites });
enabled.disabled = false;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.enabled) return;
  enabled.checked = Boolean(changes.enabled.newValue);
  if (enabled.checked) {
    enabled.disabled = false;
    status.textContent = "آماده است. داخل یک فیلد کلیک کن و دیکته را شروع کن.";
    micHelp.hidden = true;
  }
});

if (saved.activationPending && !enabled.checked) {
  void microphoneGrant().then(grant => {
    if (grant?.state === "granted") return completeActivation();
    if (saved.needsMicrophone && !enabled.checked) showMicrophoneHelp();
  }).catch(error => console.error("TalkType activation:", error));
}

enabled.addEventListener("change", async () => {
  const requested = enabled.checked;
  enabled.disabled = true;
  micHelp.hidden = true;
  try {
    if (!requested) {
      await chrome.storage.local.set({ enabled: false, activationPending: false, needsMicrophone: false });
      status.textContent = "";
      return;
    }
    status.textContent = "در حال بررسی مجوزها…";
    // Record the user's intent before Chrome can close this popup to ask for consent.
    const saveIntent = chrome.storage.local.set({ activationPending: true, needsMicrophone: false });
    const requestSites = chrome.permissions.request({ origins: sites });
    const permission = await within(Promise.all([saveIntent, requestSites]), 9000, null);
    if (!permission && !await chrome.permissions.contains({ origins: sites })) {
      enabled.checked = false;
      status.textContent = "پس از تأیید مجوز Chrome، فعال‌سازی ادامه پیدا می‌کند.";
      return;
    }
    if (permission && !permission[1]) {
      await chrome.storage.local.set({ activationPending: false });
      enabled.checked = false;
      status.textContent = "برای فعال‌کردن دیکته، دسترسی به صفحات را در Chrome تأیید کن.";
      return;
    }
    const microphone = await microphoneAccess();
    if ((await chrome.storage.local.get("enabled")).enabled) {
      enabled.checked = true;
      status.textContent = "آماده است. داخل یک فیلد کلیک کن و دیکته را شروع کن.";
      return;
    }
    if (microphone !== "granted") {
      enabled.checked = false;
      if (microphone === "no-device") {
        status.textContent = "میکروفونی پیدا نشد. آن را وصل کن و دوباره سوییچ را بزن.";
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
    status.textContent = "فعال‌کردن دیکته انجام نشد. دسترسی Chrome به میکروفون سیستم را بررسی کن.";
  } finally {
    enabled.disabled = false;
  }
});

copySettings.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(microphoneSettings);
    copySettings.textContent = "نشانی کپی شد";
  } catch {
    settingsAddress.value = microphoneSettings;
    settingsAddress.hidden = false;
    settingsAddress.select();
  }
});

advance.addEventListener("change", () => void chrome.storage.local.set({ advanceAfterDictation: advance.checked }));
function setChoosing(value) {
  choosing = value;
  candidate = null;
  pressed.clear();
  pick.textContent = choosing ? "انصراف" : "تغییر کلید";
  keyHelp.hidden = !choosing;
  status.textContent = "";
}

async function saveBinding(binding) {
  saving = true;
  try {
    await chrome.storage.local.set(binding);
    setChoosing(false);
    key.textContent = binding.holdLabel;
    status.textContent = "کلید ذخیره شد. برای استفاده، همان کلید را نگه دار.";
  } catch (error) {
    console.error(error);
    status.textContent = "ذخیرهٔ کلید انجام نشد. دوباره امتحان کن.";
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
    status.textContent = pickerText.reserved;
    return;
  }

  pressed.add(event.code);
  if (pressed.size > 1 || result.error) {
    candidate = null;
    status.textContent = pickerText[pressed.size > 1 ? "combination" : result.error];
    return;
  }
  candidate = result;
  status.textContent = "کلید را رها کن تا ذخیره شود.";
}, true);

window.addEventListener("keyup", event => {
  if (!choosing || saving || !event.isTrusted) return;
  pressed.delete(event.code);
  if (pressed.size !== 0 || candidate?.holdCode !== event.code) return;
  const released = classifyKey(event);
  if (released.error) {
    candidate = null;
    status.textContent = pickerText[released.error];
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  void saveBinding(candidate);
}, true);

window.addEventListener("blur", () => {
  candidate = null;
  pressed.clear();
  if (choosing) status.textContent = "";
});

const modelSettings = document.querySelector("#model-settings");
const modelList = document.querySelector("#model-list");
const modelStatus = document.querySelector("#model-status");
const modelRows = new Map();
const languageRow = document.querySelector("#dictation-language-row");
const languagePicker = document.querySelector("#dictation-language");
const languageHint = document.querySelector("#language-hint");
let languageWrites = Promise.resolve();

function saveLanguageSettings(task) {
  languageWrites = languageWrites.then(task).catch(() => {
    modelStatus.textContent = "ذخیرهٔ تنظیم زبان انجام نشد.";
  }).then(() => refreshModels());
}

languagePicker.addEventListener("change", () => {
  const selected = languagePicker.value;
  saveLanguageSettings(() => chrome.storage.local.set({ dictationLanguage: selected }));
});

for (const [language, { label, file }] of Object.entries(languages)) {
  const row = document.createElement("div");
  row.className = "model-row";
  const name = document.createElement("span");
  name.textContent = `${label} · ${(files[file].size / 1e6).toFixed(1)} MB`;
  const button = document.createElement("button");
  button.type = "button";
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
      const saved = await chrome.storage.local.get("disabledLanguages");
      const disabled = new Set(Array.isArray(saved.disabledLanguages) ? saved.disabledLanguages : []);
      if (checked) disabled.delete(language);
      else disabled.add(language);
      await chrome.storage.local.set({ disabledLanguages: [...disabled] });
    });
  });
  actions.append(toggleLabel, button);
  row.append(name, actions);
  modelList.append(row);
  modelRows.set(language, { button, toggle, toggleLabel });
  button.onclick = async () => {
    button.disabled = true;
    modelStatus.textContent = "";
    try {
      const command = button.dataset.installed === "true" ? "remove-model" : "download-model";
      if (!await chrome.runtime.sendMessage({ to: "background", command, language })) {
        modelStatus.textContent = "منتظر پایان عملیات مدل بمان و دوباره امتحان کن.";
      }
    } catch {
      modelStatus.textContent = "عملیات مدل انجام نشد.";
    }
    await refreshModels();
  };
}

let modelRefresh = 0;
async function refreshModels(initial = false) {
  const revision = ++modelRefresh;
  try {
    const [installed, job, preferences] = await Promise.all([
      installedModels(), chrome.runtime.sendMessage({ to: "background", command: "model-state" }),
      chrome.storage.local.get(["disabledLanguages", "dictationLanguage"]),
    ]);
    if (revision !== modelRefresh) return;
    const active = activeLanguages(installed, preferences);
    const selected = dictationLanguage(installed, preferences);
    if (initial && (!installed.length || !selected)) modelSettings.open = true;
    languageRow.hidden = active.length < 2;
    const previousOptions = [...languagePicker.options].slice(1).map(option => option.value);
    if (previousOptions.join(",") !== active.join(",")) {
      languagePicker.replaceChildren(new Option("انتخاب زبان", ""));
      for (const code of active) languagePicker.add(new Option(languages[code].label, code));
    }
    languagePicker.value = selected ?? "";
    languageHint.textContent = selected ? `دیکته به زبان ${languages[selected].label}`
      : active.length ? "یک زبان برای شروع دیکته انتخاب کن."
      : installed.length ? "یک زبان نصب‌شده را روشن کن." : "";
    for (const [code, { button, toggle, toggleLabel }] of modelRows) {
      const ready = installed.includes(code);
      toggleLabel.hidden = !ready;
      toggle.checked = active.includes(code);
      button.dataset.installed = String(ready);
      button.textContent = job?.language === code
        ? (job.command === "download-model" ? `${job.percent}٪` : "در حال حذف…")
        : (ready ? "حذف" : "دانلود");
      button.disabled = Boolean(job);
    }
  } catch {
    modelStatus.textContent = "خواندن وضعیت مدل‌ها انجام نشد.";
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || message.to !== "model-popup") return;
  if (message.error) modelStatus.textContent = message.error;
  void refreshModels();
});
void refreshModels(true);
