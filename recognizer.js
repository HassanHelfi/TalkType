import { languages, readModel } from "./models.js";

// One worker serves many dictations: the model stays loaded and each dictation gets its own engine session.
let engine;
let model;
let modelLanguage;
let session;
let sessionId;
let pcm;
let committedText = "";
let draft = [];
const previewIntervalSamples = 1920;
let processedSamples = 0;
let nextPreviewSample = 0;
let previewChanged = false;
let lastPreview;
const decoder = new TextDecoder();

function put(bytes) {
  const pointer = engine.tinyasr_alloc(bytes.byteLength);
  new Uint8Array(engine.memory.buffer, pointer, bytes.byteLength).set(bytes);
  return pointer;
}

function readString(pointer) {
  if (!pointer) return "";
  const bytes = new Uint8Array(engine.memory.buffer, pointer);
  const end = bytes.indexOf(0);
  return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end));
}

async function load(code) {
  if (!Object.hasOwn(languages, code)) throw new Error("Missing dictation language");
  if (modelLanguage) throw new Error("This worker already holds another model");
  const response = await fetch("assets/tinyasr.wasm");
  if (!response.ok) throw new Error("Missing TinyASR engine");
  const [{ instance }, modelBytes, vadBytes] = await Promise.all([
    response.arrayBuffer().then(bytes => WebAssembly.instantiate(bytes, {
      env: { now: () => performance.now() / 1000 },
    })),
    readModel(languages[code].file), readModel("silero_vad.onnx.gz"),
  ]);
  engine = instance.exports;
  const asr = put(modelBytes);
  const vad = put(vadBytes);
  const error = put(new Uint8Array(512));
  try {
    model = engine.tinyasr_load(asr, modelBytes.length, vad, vadBytes.length, error, 512);
    if (!model) throw new Error(readString(error) || "TinyASR model did not load");
  } finally {
    engine.tinyasr_dealloc(asr, modelBytes.length);
    engine.tinyasr_dealloc(vad, vadBytes.length);
    engine.tinyasr_dealloc(error, 512);
  }
  pcm = engine.tinyasr_alloc(640 * Float32Array.BYTES_PER_ELEMENT);
  modelLanguage = code;
}

function endSession() {
  if (session) engine.tinyasr_session_free(session);
  session = null;
  sessionId = null;
}

async function start(id, code) {
  if (modelLanguage !== code) await load(code);
  endSession();
  committedText = "";
  draft = [];
  processedSamples = 0;
  nextPreviewSample = 0;
  previewChanged = false;
  lastPreview = undefined;

  const error = put(new Uint8Array(512));
  const language = new TextEncoder().encode(code + "\0");
  const lang = put(language);
  try {
    session = engine.tinyasr_session_new(model, lang, engine.tinyasr_clock(), 4, 0, error, 512);
    if (!session) throw new Error(readString(error) || "TinyASR session did not start");
  } finally {
    engine.tinyasr_dealloc(lang, language.length);
    engine.tinyasr_dealloc(error, 512);
  }
  sessionId = id;
}

function append(text, words) {
  for (const word of words) {
    const joined = !text || word.join || word.text === "\n" || word.text === "\n\n";
    text += (joined ? "" : " ") + word.text;
  }
  return text;
}

function collect(pointer) {
  const events = JSON.parse(readString(pointer));
  for (const event of events) {
    if (event.type === "partial") {
      draft = [...event.open, ...event.tail];
    } else if (event.type === "replace" || event.type === "commit") {
      committedText = append(event.type === "replace" ? "" : committedText, event.words);
      draft = [];
    }
  }
  return events.length > 0;
}

function publishPreview() {
  // Audio messages keep arriving even when Chrome delays timers in the offscreen document.
  if (!previewChanged || processedSamples < nextPreviewSample) return;
  previewChanged = false;
  const committed = committedText.trim();
  const text = draft.length ? append(committedText, draft).trim() : committed;
  if ((!lastPreview && !text) ||
      (lastPreview?.text === text && lastPreview.committed === committed)) return;
  lastPreview = { text, committed };
  nextPreviewSample = processedSamples + previewIntervalSamples;
  self.postMessage({ type: "preview", id: sessionId, ...lastPreview });
}

function push(samples) {
  new Float32Array(engine.memory.buffer, pcm, samples.length).set(samples);
  processedSamples += samples.length;
  const changed = collect(engine.tinyasr_session_push(session, pcm, samples.length));
  previewChanged ||= changed;
  publishPreview();
}

let queue = Promise.resolve();
let failed = false;

async function handle(data) {
  if (failed) return;
  if (data.type === "start") {
    await start(data.id, data.language);
  } else if (!session || data.id !== sessionId) {
    return;
  } else if (data.type === "pcm") {
    push(data.samples);
  } else if (data.type === "stop") {
    collect(engine.tinyasr_session_finish(session));
    self.postMessage({ type: "result", id: sessionId, text: committedText.trim() });
    endSession();
  } else if (data.type === "cancel") {
    endSession();
  }
}

self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data)).catch(error => {
    console.error(error);
    if (failed) return;
    failed = true;
    self.postMessage({ type: "error", id: data.id });
  });
};
