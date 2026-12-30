import { files } from "./model-files.js";

const base = "https://raw.githubusercontent.com/dkaraush/tinyasr/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/models/";
const cacheName = "talktype-models-v1";
export const languages = Object.freeze({
  fa: { label: "فارسی", file: "fa.tzf.gz" },
  en: { label: "انگلیسی", file: "en-ru-uk.tzf.gz" },
  ar: { label: "عربی", file: "ar.tzf.gz" },
});
const vadFile = "silero_vad.onnx.gz";
const languageFile = "tinylid.bin.gz";

export async function installedModels() {
  const cache = await caches.open(cacheName);
  if (!await cache.match(base + vadFile)) return [];
  const installed = await Promise.all(Object.entries(languages).map(async ([code, model]) =>
    await cache.match(base + model.file) ? code : null));
  return installed.filter(Boolean);
}

export function activeLanguages(installed, settings = {}) {
  const disabled = Array.isArray(settings.disabledLanguages) ? settings.disabledLanguages : [];
  return installed.filter(code => !disabled.includes(code));
}

export function dictationLanguage(installed, settings = {}) {
  const active = activeLanguages(installed, settings);
  if (active.length === 1) return active[0];
  return active.includes(settings.dictationLanguage) ? settings.dictationLanguage : null;
}

export async function readModel(file) {
  const response = await (await caches.open(cacheName)).match(base + file);
  if (!response) throw new Error("Missing local model: " + file);
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function modelError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export async function downloadModel(code, progress) {
  const cache = await caches.open(cacheName);
  const names = [vadFile, languages[code].file];
  const total = names.reduce((sum, name) => sum + files[name].size, 0);
  let received = 0;
  let previousPercent = -1;
  function report() {
    const percent = Math.floor(received / total * 100);
    if (percent !== previousPercent) {
      previousPercent = percent;
      progress(percent);
    }
  }
  for (const name of names) {
    const url = base + name;
    const { size, sha256 } = files[name];
    if (await cache.match(url)) {
      received += size;
      report();
      continue;
    }
    let response;
    try {
      response = await fetch(url, {
        credentials: "omit", signal: AbortSignal.timeout(600000),
      });
    } catch (cause) {
      if (cause?.name === "TimeoutError" || cause?.name === "AbortError") {
        throw modelError("timeout", "Model download timed out");
      }
      throw modelError("network", cause?.message || "Network error during model download");
    }
    if (!response.ok || !response.body) {
      throw modelError("http", "Model download: " + response.status);
    }
    const data = new Uint8Array(size);
    const reader = response.body.getReader();
    let offset = 0;
    try {
      while (true) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (cause) {
          if (cause?.name === "TimeoutError" || cause?.name === "AbortError") {
            throw modelError("timeout", "Model download timed out");
          }
          throw modelError("network", cause?.message || "Connection interrupted");
        }
        const { done, value } = chunk;
        if (done) break;
        if (offset + value.length > size) throw modelError("integrity", "Unexpected model size");
        data.set(value, offset);
        offset += value.length;
        received += value.length;
        report();
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (offset !== size) throw modelError("network", "Incomplete model download");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== sha256) throw modelError("integrity", "Model integrity check failed");
    try {
      await cache.put(url, new Response(data));
    } catch (cause) {
      if (cause?.name === "QuotaExceededError") {
        throw modelError("quota", "Storage quota exceeded");
      }
      throw cause;
    }
  }
}

export async function removeModel(code) {
  const cache = await caches.open(cacheName);
  await cache.delete(base + languages[code].file);
  if (!(await installedModels()).length) {
    await Promise.all([vadFile, languageFile].map(name => cache.delete(base + name)));
  }
}
