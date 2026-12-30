import test from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.caches = {
  async open() {
    return {
      async match(url) { return store.has(url) ? new Response(store.get(url)) : undefined; },
      async put(url, response) { store.set(url, await response.arrayBuffer()); },
      async delete(url) { return store.delete(url); },
    };
  },
};

const { activeLanguages, dictationLanguage, downloadModel, installedModels, removeModel } = await import("../models.js");
const base = "https://raw.githubusercontent.com/dkaraush/tinyasr/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/models/";

test("downloadModel tags HTTP and network failures with error codes", async () => {
  store.clear();
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(null, { status: 503 });
    await assert.rejects(
      downloadModel("fa", () => {}),
      err => err.code === "http",
    );

    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    await assert.rejects(
      downloadModel("fa", () => {}),
      err => err.code === "network",
    );

    globalThis.fetch = async () => {
      const err = new Error("timeout");
      err.name = "TimeoutError";
      throw err;
    };
    await assert.rejects(
      downloadModel("fa", () => {}),
      err => err.code === "timeout",
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("activeLanguages and dictationLanguage selection", () => {
  assert.deepEqual(activeLanguages(["fa", "en"], { disabledLanguages: ["en"] }), ["fa"]);
  assert.equal(dictationLanguage(["fa", "en"], { disabledLanguages: ["en"] }), "fa");
  assert.equal(dictationLanguage(["fa", "en"], { dictationLanguage: "en" }), "en");
  assert.equal(dictationLanguage(["fa", "en"], {}), null);
  assert.equal(dictationLanguage([], {}), null);
});

test("installedModels requires VAD and removeModel cleans up VAD when last model removed", async () => {
  store.clear();
  store.set(base + "fa.tzf.gz", new Uint8Array([1]));
  assert.deepEqual(await installedModels(), []);

  store.set(base + "silero_vad.onnx.gz", new Uint8Array([2]));
  store.set(base + "en-ru-uk.tzf.gz", new Uint8Array([3]));
  store.set(base + "tinylid.bin.gz", new Uint8Array([4]));
  assert.deepEqual(await installedModels(), ["fa", "en"]);

  await removeModel("fa");
  assert.deepEqual(await installedModels(), ["en"]);
  assert.equal(store.has(base + "silero_vad.onnx.gz"), true);

  await removeModel("en");
  assert.deepEqual(await installedModels(), []);
  assert.equal(store.has(base + "silero_vad.onnx.gz"), false);
  assert.equal(store.has(base + "tinylid.bin.gz"), false);
});
