import test from "node:test";
import assert from "node:assert/strict";
import { within } from "../deadline.js";

test("within resolves with promise value when faster than deadline", async () => {
  assert.equal(await within(Promise.resolve("ok"), 100, "fallback"), "ok");
});

test("within returns fallback when promise exceeds deadline", async () => {
  const never = new Promise(() => {});
  assert.equal(await within(never, 15, "fallback"), "fallback");
});

test("within propagates rejection before deadline", async () => {
  await assert.rejects(
    within(Promise.reject(new Error("boom")), 100, "fallback"),
    /boom/,
  );
});
