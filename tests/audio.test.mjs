import test from "node:test";
import assert from "node:assert/strict";

const messageListeners = [];
const notifications = [];
const cacheStore = new Map();
const base = "https://raw.githubusercontent.com/dkaraush/tinyasr/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/models/";

globalThis.caches = {
  async open() {
    return {
      async match(url) { return cacheStore.has(url) ? new Response(cacheStore.get(url)) : undefined; },
      async put(url, res) { cacheStore.set(url, await res.arrayBuffer()); },
      async delete(url) { return cacheStore.delete(url); },
    };
  },
};

let lastWorker;
globalThis.Worker = class MockWorker {
  constructor() {
    lastWorker = this;
    this.messages = [];
  }
  postMessage(msg) { this.messages.push(msg); }
  terminate() { this.terminated = true; }
};

let getUserMediaImpl = async () => ({
  getTracks: () => [{ stop() {} }],
  getAudioTracks: () => [{ addEventListener() {} }],
});
Object.defineProperty(globalThis, "navigator", {
  value: {
    mediaDevices: { getUserMedia: (...args) => getUserMediaImpl(...args) },
    permissions: { query: async () => ({ state: "granted" }) },
  },
  configurable: true,
});

globalThis.AudioContext = class MockAudioContext {
  constructor() {
    this.state = "suspended";
    this.audioWorklet = { addModule: async () => {} };
    this.destination = {};
  }
  createMediaStreamSource() {
    return { connect: () => ({ connect: () => {} }), disconnect() {} };
  }
  async resume() { this.state = "running"; }
  async close() { this.state = "closed"; }
};

globalThis.AudioWorkletNode = class MockWorkletNode {
  constructor() {
    this.port = { postMessage() {}, onmessage: null };
  }
  disconnect() {}
};

globalThis.chrome = {
  runtime: {
    id: "test-id",
    sendMessage: async msg => { notifications.push(msg); },
    onMessage: { addListener(fn) { messageListeners.push(fn); } },
  },
};

await import("../audio.js");

function sendAudio(msg, sender = { id: "test-id" }) {
  return new Promise(resolve => {
    let replied = false;
    const ret = messageListeners[0]({ to: "audio", ...msg }, sender, value => {
      replied = true;
      resolve(value);
    });
    if (!replied && ret !== true) resolve(undefined);
  });
}

test("start replies false when busy and stop/cancel reply false for mismatched key", async () => {
  cacheStore.clear();
  cacheStore.set(base + "silero_vad.onnx.gz", new Uint8Array([1]));
  cacheStore.set(base + "fa.tzf.gz", new Uint8Array([2]));
  notifications.length = 0;

  assert.equal(await sendAudio({ command: "stop", target: { key: "missing" } }), false);
  assert.equal(await sendAudio({ command: "cancel", target: { key: "missing" } }), false);

  const started = await sendAudio({
    command: "start",
    target: { key: "k1", tabId: 1, windowId: 1, documentId: "d1", continuous: false },
    languageSettings: { dictationLanguage: "fa", disabledLanguages: [] },
  });
  assert.equal(started, true);

  assert.equal(await sendAudio({
    command: "start",
    target: { key: "k2", tabId: 1, windowId: 1, documentId: "d1", continuous: false },
    languageSettings: { dictationLanguage: "fa", disabledLanguages: [] },
  }), false);

  assert.equal(await sendAudio({ command: "stop", target: { key: "wrong" } }), false);
  assert.equal(await sendAudio({ command: "cancel", target: { key: "k1" } }), true);
});

test("remove-model cancels an active dictation even before worker finishes loading", async () => {
  cacheStore.clear();
  cacheStore.set(base + "silero_vad.onnx.gz", new Uint8Array([1]));
  cacheStore.set(base + "fa.tzf.gz", new Uint8Array([2]));
  notifications.length = 0;

  let releaseMic;
  getUserMediaImpl = () => new Promise(resolve => { releaseMic = resolve; });

  assert.equal(await sendAudio({
    command: "start",
    target: { key: "k-rm", tabId: 1, windowId: 1, documentId: "d1", continuous: false },
    languageSettings: { dictationLanguage: "fa", disabledLanguages: [] },
  }), true);
  await new Promise(r => setTimeout(r, 10));

  assert.equal(await sendAudio({ command: "remove-model", language: "fa" }), true);
  let stopped = false;
  releaseMic?.({
    getTracks: () => [{ stop() { stopped = true; } }],
    getAudioTracks: () => [{ addEventListener() {} }],
  });
  await new Promise(r => setTimeout(r, 20));

  assert.equal(stopped, true);
  assert.ok(notifications.some(n => n.state === "error" && n.target?.key === "k-rm"));
  assert.equal(await sendAudio({ command: "state" }), null);
});

test("NotReadableError reports microphone busy message", async () => {
  cacheStore.clear();
  cacheStore.set(base + "silero_vad.onnx.gz", new Uint8Array([1]));
  cacheStore.set(base + "fa.tzf.gz", new Uint8Array([2]));
  notifications.length = 0;

  getUserMediaImpl = async () => {
    const err = new Error("Device in use");
    err.name = "NotReadableError";
    throw err;
  };

  assert.equal(await sendAudio({
    command: "start",
    target: { key: "k-busy", tabId: 1, windowId: 1, documentId: "d1", continuous: false },
    languageSettings: { dictationLanguage: "fa", disabledLanguages: [] },
  }), true);
  await new Promise(r => setTimeout(r, 30));

  const errorNotice = notifications.find(n => n.state === "error" && n.target?.key === "k-busy");
  assert.ok(errorNotice);
  assert.match(errorNotice.text, /اشغال/);
});
