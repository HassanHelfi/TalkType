import test from "node:test";
import assert from "node:assert/strict";

const listeners = {};
const badgeCalls = [];
const tabMessages = [];
const audioMessages = [];
const storageData = { enabled: true };
let badgeText = "";
let tabMessageHandler = async () => true;
let audioHandler = async () => true;

const offscreenUrl = "chrome-extension://test-id/offscreen.html";

function event() {
  const list = [];
  return {
    addListener(fn) { list.push(fn); },
    dispatch(...args) {
      let last;
      for (const fn of list) last = fn(...args);
      return last;
    },
  };
}

listeners.onMessage = event();
listeners.onInstalled = event();
listeners.onStartup = event();
listeners.permissionsAdded = event();
listeners.permissionsRemoved = event();
listeners.storageChanged = event();
listeners.tabActivated = event();
listeners.tabRemoved = event();
listeners.tabUpdated = event();
listeners.windowFocusChanged = event();

globalThis.chrome = {
  runtime: {
    id: "test-id",
    getURL: path => `chrome-extension://test-id/${path}`,
    getPlatformInfo: async () => ({ os: "linux" }),
    getContexts: async () => [{ contextType: "OFFSCREEN_DOCUMENT" }],
    sendMessage: async msg => {
      audioMessages.push(msg);
      return audioHandler(msg);
    },
    onMessage: listeners.onMessage,
    onInstalled: listeners.onInstalled,
    onStartup: listeners.onStartup,
  },
  permissions: {
    contains: async () => true,
    onAdded: listeners.permissionsAdded,
    onRemoved: listeners.permissionsRemoved,
  },
  storage: {
    local: {
      get: async keys => {
        if (typeof keys === "string") return { [keys]: storageData[keys] };
        const result = {};
        for (const k of keys) result[k] = storageData[k];
        return result;
      },
      set: async obj => { Object.assign(storageData, obj); },
    },
    onChanged: listeners.storageChanged,
  },
  action: {
    setBadgeText: async ({ tabId, text }) => { badgeText = text; badgeCalls.push({ kind: "text", tabId, text }); },
    setBadgeBackgroundColor: async () => {},
    setTitle: async ({ tabId, title }) => { badgeCalls.push({ kind: "title", tabId, title }); },
    getBadgeText: async () => badgeText,
    setIcon: async () => {},
  },
  tabs: {
    get: async id => ({ id, active: true, windowId: 1 }),
    query: async () => [],
    sendMessage: async (tabId, msg, opts) => {
      tabMessages.push({ tabId, msg, opts });
      return tabMessageHandler(tabId, msg, opts);
    },
    onActivated: listeners.tabActivated,
    onRemoved: listeners.tabRemoved,
    onUpdated: listeners.tabUpdated,
  },
  windows: {
    onFocusChanged: listeners.windowFocusChanged,
  },
  scripting: {
    getRegisteredContentScripts: async () => [],
    registerContentScripts: async () => {},
    updateContentScripts: async () => {},
    executeScript: async () => {},
  },
  offscreen: {
    createDocument: async () => {},
  },
};

await import("../background.js");

function sendBg(message, sender) {
  return new Promise(resolve => {
    let replied = false;
    const ret = listeners.onMessage.dispatch(message, sender, value => {
      replied = true;
      resolve(value);
    });
    if (!replied && ret !== true) resolve(undefined);
  });
}

test("workspace-key rejects third-party iframe inside Google Docs tab", async () => {
  tabMessages.length = 0;
  const sender = {
    id: "test-id",
    frameId: 5,
    origin: "https://evil.example",
    url: "https://evil.example/embed",
    tab: { id: 10, active: true, url: "https://docs.google.com/document/d/abc123/edit" },
  };
  const ok = await sendBg({ to: "background", command: "workspace-key", action: "start" }, sender);
  assert.equal(ok, false);
  assert.equal(tabMessages.length, 0);
});

test("workspace-key accepts same-origin docs.google.com iframe", async () => {
  tabMessages.length = 0;
  tabMessageHandler = async () => true;
  const sender = {
    id: "test-id",
    frameId: 5,
    origin: "https://docs.google.com",
    url: "https://docs.google.com/document/d/abc123/frame",
    tab: { id: 10, active: true, url: "https://docs.google.com/document/d/abc123/edit" },
  };
  const ok = await sendBg({ to: "background", command: "workspace-key", action: "start" }, sender);
  assert.equal(ok, true);
  assert.equal(tabMessages.length, 1);
  assert.equal(tabMessages[0].msg.command, "workspace-key");
  assert.equal(tabMessages[0].msg.frameId, 5);
});

test("workspace-key accepts Google Slides presentation URLs from docs.google.com iframe", async () => {
  tabMessages.length = 0;
  tabMessageHandler = async () => true;
  const sender = {
    id: "test-id",
    frameId: 7,
    origin: "https://docs.google.com",
    url: "https://docs.google.com/presentation/d/xyz/frame",
    tab: { id: 11, active: true, url: "https://docs.google.com/presentation/d/xyz/edit" },
  };
  const ok = await sendBg({ to: "background", command: "workspace-key", action: "start" }, sender);
  assert.equal(ok, true);
  assert.equal(tabMessages.length, 1);
});

test("slow preview does not block cancel command on control queue", async () => {
  audioMessages.length = 0;
  tabMessages.length = 0;
  let releasePreview;
  tabMessageHandler = async (_tabId, msg) => {
    if (msg.command === "preview") {
      await new Promise(resolve => { releasePreview = resolve; });
    }
    return true;
  };
  audioHandler = async () => true;

  const target = { tabId: 1, windowId: 1, documentId: "doc-1", key: "sess-slow", continuous: false };
  await listeners.onMessage.dispatch(
    { to: "background", target, state: "preview", text: "سلام", committed: "" },
    { id: "test-id", url: offscreenUrl },
    () => {},
  );
  // Give the preview update task a tick to start waiting inside page().
  await new Promise(r => setTimeout(r, 10));

  const cancelResult = await Promise.race([
    sendBg(
      { to: "background", command: "cancel", key: "sess-slow" },
      { id: "test-id", documentId: "doc-1", tab: { id: 1, windowId: 1, active: true } },
    ),
    new Promise((_, reject) => setTimeout(() => reject(new Error("cancel blocked by preview")), 200)),
  ]);
  assert.equal(cancelResult, true);
  assert.ok(audioMessages.some(m => m.command === "cancel" && m.target.key === "sess-slow"));
  releasePreview?.();
  await new Promise(r => setTimeout(r, 20));
});

test("result clears pending preview for same session and preserves cross-session order", async () => {
  tabMessages.length = 0;
  const order = [];
  let releaseFirst;
  let firstStarted;
  const firstStartedPromise = new Promise(resolve => { firstStarted = resolve; });
  tabMessageHandler = async (_tabId, msg) => {
    order.push(`${msg.key}:${msg.command}:${msg.text ?? ""}`);
    if (msg.key === "s1" && msg.command === "notice") {
      firstStarted();
      await new Promise(resolve => { releaseFirst = resolve; });
    }
    return true;
  };

  const t1 = { tabId: 2, windowId: 1, documentId: "d1", key: "s1", continuous: false };
  const t2 = { tabId: 2, windowId: 1, documentId: "d1", key: "s2", continuous: false };
  const sender = { id: "test-id", url: offscreenUrl };

  listeners.onMessage.dispatch({ to: "background", target: t1, state: "recording", text: "REC" }, sender, () => {});
  await firstStartedPromise;
  listeners.onMessage.dispatch({ to: "background", target: t1, state: "preview", text: "old", committed: "" }, sender, () => {});
  listeners.onMessage.dispatch({ to: "background", target: t1, state: "result", text: "final1", advance: false }, sender, () => {});
  listeners.onMessage.dispatch({ to: "background", target: t2, state: "preview", text: "new2", committed: "" }, sender, () => {});

  releaseFirst?.();
  await new Promise(r => setTimeout(r, 30));

  assert.deepEqual(order, [
    "s1:notice:REC",
    "s1:finish:final1",
    "s2:preview:new2",
  ]);
});

test("start aborts if extension is disabled or tab becomes inactive during offscreen startup", async () => {
  audioMessages.length = 0;
  let releaseContexts;
  const origGetContexts = globalThis.chrome.runtime.getContexts;
  const origCreateDocument = globalThis.chrome.offscreen.createDocument;
  const origTabsGet = globalThis.chrome.tabs.get;

  globalThis.chrome.runtime.getContexts = async () => [];
  globalThis.chrome.offscreen.createDocument = () => new Promise(resolve => { releaseContexts = resolve; });
  let tabActive = true;
  globalThis.chrome.tabs.get = async id => ({ id, active: tabActive, windowId: 1 });
  storageData.enabled = true;
  audioHandler = async msg => (msg.command === "state" ? null : true);

  try {
    const startPromise = sendBg(
      { to: "background", command: "start", key: "k-cold" },
      { id: "test-id", documentId: "doc-cold", tab: { id: 7, windowId: 1, active: true } },
    );
    await new Promise(r => setTimeout(r, 10));
    tabActive = false;
    releaseContexts?.();

    const result = await startPromise;
    assert.equal(result, false);
    assert.equal(audioMessages.some(m => m.command === "start" && m.target?.key === "k-cold"), false);
  } finally {
    globalThis.chrome.runtime.getContexts = origGetContexts;
    globalThis.chrome.offscreen.createDocument = origCreateDocument;
    globalThis.chrome.tabs.get = origTabsGet;
  }
});

test("start refuses to begin dictation on a host listed in disabledHosts", async () => {
  audioMessages.length = 0;
  storageData.enabled = true;
  storageData.disabledHosts = ["blocked.example"];
  audioHandler = async msg => (msg.command === "state" ? null : true);

  try {
    const result = await sendBg(
      { to: "background", command: "start", key: "k-blocked" },
      { id: "test-id", documentId: "doc-b", tab: { id: 9, windowId: 1, active: true, url: "https://blocked.example/page" } },
    );
    assert.equal(result, false);
    assert.equal(audioMessages.some(m => m.command === "start" && m.target?.key === "k-blocked"), false);
  } finally {
    delete storageData.disabledHosts;
  }
});
