import test from "node:test";
import assert from "node:assert/strict";
import {
  REPO_URL,
  RELEASES_URL,
  checkForUpdates,
  compareVersions,
  describeUpdateError,
  isHostDisabled,
  normalizeHost,
  normalizeVersion,
  safeRepoUrl,
} from "../updates.js";

test("normalizeVersion and compareVersions handle v-prefix and semver", () => {
  assert.equal(normalizeVersion("v0.8.3"), "0.8.3");
  assert.equal(normalizeVersion("0.8.1"), "0.8.1");
  assert.equal(normalizeVersion("invalid"), null);
  assert.equal(compareVersions("0.8.3", "0.8.1"), 1);
  assert.equal(compareVersions("v0.8.1", "0.8.1"), 0);
  assert.equal(compareVersions("0.8.0", "0.8.1"), -1);
  assert.equal(compareVersions("1.0.0", "0.99.9"), 1);
});

test("safeRepoUrl only allows HassanHelfi/TalkType URLs", () => {
  assert.equal(safeRepoUrl(`${REPO_URL}/releases/tag/0.8.3`), `${REPO_URL}/releases/tag/0.8.3`);
  assert.equal(safeRepoUrl("https://evil.example/fake"), RELEASES_URL);
  assert.equal(safeRepoUrl("javascript:alert(1)"), RELEASES_URL);
});

test("normalizeHost and isHostDisabled handle URLs and hostnames safely", () => {
  assert.equal(normalizeHost("https://GitHub.com/ahb1390/TalkType"), "github.com");
  assert.equal(normalizeHost("chrome://settings"), "");
  assert.equal(normalizeHost("example.com."), "example.com");
  assert.equal(isHostDisabled("https://github.com/issues", ["github.com"]), true);
  assert.equal(isHostDisabled("https://docs.google.com/document/d/1", ["github.com"]), false);
});

test("checkForUpdates detects newer GitHub release and falls back to manifest.json on 404", async () => {
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      tag_name: "0.8.3",
      html_url: `${REPO_URL}/releases/tag/0.8.3`,
      published_at: "2026-12-30T10:00:00Z",
    }), { status: 200 });

    const res = await checkForUpdates("0.8.1");
    assert.equal(res.status, "update-available");
    assert.equal(res.latestVersion, "0.8.3");
    assert.equal(res.url, `${REPO_URL}/releases/tag/0.8.3`);

    let call = 0;
    globalThis.fetch = async () => {
      call++;
      if (call === 1) return new Response(null, { status: 404 });
      return new Response(JSON.stringify({ version: "0.8.1" }), { status: 200 });
    };
    const res2 = await checkForUpdates("0.8.1");
    assert.equal(res2.status, "up-to-date");
    assert.equal(res2.url, REPO_URL);

    globalThis.fetch = async () => new Response(null, { status: 429 });
    await assert.rejects(checkForUpdates("0.8.1"), err => err.code === "rate-limit");
    assert.match(describeUpdateError({ code: "rate-limit" }), /GitHub/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
