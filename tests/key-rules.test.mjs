import test from "node:test";
import assert from "node:assert/strict";
import { classifyKey, defaultBindingFor, storedHoldKey } from "../key-rules.js";

test("defaultBindingFor returns Option on mac and Control otherwise", () => {
  assert.deepEqual(defaultBindingFor("mac"), { holdCode: "AltRight", holdLabel: "Option راست" });
  assert.deepEqual(defaultBindingFor("MacIntel"), { holdCode: "AltRight", holdLabel: "Option راست" });
  assert.deepEqual(defaultBindingFor("win"), { holdCode: "ControlRight", holdLabel: "Control راست" });
  assert.deepEqual(defaultBindingFor("linux"), { holdCode: "ControlRight", holdLabel: "Control راست" });
});

test("storedHoldKey validates saved binding and falls back when invalid", () => {
  const fallback = { holdCode: "ControlRight", holdLabel: "Control راست" };
  assert.deepEqual(
    storedHoldKey({ holdCode: "KeyV", holdLabel: "v" }, fallback),
    { holdCode: "KeyV", holdLabel: "V" },
  );
  assert.deepEqual(
    storedHoldKey({ holdCode: "ControlRight", holdLabel: "Control راست" }, fallback),
    fallback,
  );
  assert.deepEqual(
    storedHoldKey({ holdCode: "Key1", holdLabel: "1" }, fallback),
    fallback,
  );
});

test("classifyKey accepts single Latin letter without modifiers", () => {
  assert.deepEqual(
    classifyKey({ code: "KeyK", key: "k", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false }),
    { holdCode: "KeyK", holdLabel: "K" },
  );
});

test("classifyKey treats AltRight with AltGraph as reserved instead of combination", () => {
  assert.deepEqual(
    classifyKey({ code: "AltRight", key: "AltGraph", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false }),
    { error: "reserved" },
  );
});

test("classifyKey detects self modifiers, combinations, non-ASCII, and reserved keys", () => {
  assert.deepEqual(
    classifyKey({ code: "ControlRight", key: "Control", altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, isComposing: false }),
    { error: "reserved" },
  );
  assert.deepEqual(
    classifyKey({ code: "KeyK", key: "k", altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, isComposing: false }),
    { error: "combination" },
  );
  assert.deepEqual(
    classifyKey({ code: "KeyA", key: "ش", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false }),
    { error: "english" },
  );
  assert.deepEqual(
    classifyKey({ code: "Escape", key: "Escape", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false }),
    { error: "reserved" },
  );
  assert.deepEqual(
    classifyKey({ code: "Digit1", key: "1", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false }),
    { error: "letter" },
  );
});
