export const REPO_OWNER = "HassanHelfi";
export const REPO_NAME = "TalkType";
export const REPO_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const ENGINE_LICENSE_URL = "https://github.com/dkaraush/tinyasr/blob/main/LICENSE";
export const ENGINE_EXCEPTION_URL = "https://github.com/dkaraush/tinyasr/blob/main/LICENSE-EXCEPTION.md";

const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const RAW_MANIFEST_URL = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main/manifest.json`;

function updateError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function normalizeVersion(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^v/i, "");
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

export function compareVersions(a, b) {
  const na = normalizeVersion(a);
  const nb = normalizeVersion(b);
  if (!na || !nb) return null;
  const pa = na.split(".").map(Number);
  const pb = nb.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function safeRepoUrl(url, fallback = RELEASES_URL) {
  if (typeof url === "string" && url.startsWith(`${REPO_URL}/`)) return url;
  if (url === REPO_URL) return REPO_URL;
  return fallback;
}

async function fetchJson(url, timeoutMs = 10000) {
  let response;
  try {
    response = await fetch(url, {
      credentials: "omit",
      cache: "no-store",
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    if (cause?.name === "TimeoutError" || cause?.name === "AbortError") {
      throw updateError("timeout", "Update check timed out");
    }
    throw updateError("network", cause?.message || "Network error during update check");
  }
  if (response.status === 403 || response.status === 429) {
    throw updateError("rate-limit", "GitHub rate limit reached");
  }
  if (response.status === 404) {
    return { notFound: true };
  }
  if (!response.ok) {
    throw updateError("http", `GitHub responded with ${response.status}`);
  }
  try {
    return { data: await response.json() };
  } catch {
    throw updateError("invalid", "Invalid JSON response from GitHub");
  }
}

export async function checkForUpdates(currentVersion) {
  const current = normalizeVersion(currentVersion);
  if (!current) throw updateError("invalid", "Invalid current version");

  let latestRaw = null;
  let url = RELEASES_URL;
  let publishedAt = null;

  const releaseResult = await fetchJson(LATEST_RELEASE_API);
  if (!releaseResult.notFound) {
    const release = releaseResult.data;
    latestRaw = release?.tag_name || release?.name || null;
    url = safeRepoUrl(release?.html_url, RELEASES_URL);
    publishedAt = typeof release?.published_at === "string" ? release.published_at : null;
  } else {
    const manifestResult = await fetchJson(RAW_MANIFEST_URL);
    if (manifestResult.notFound) {
      throw updateError("http", "No release or manifest found");
    }
    latestRaw = manifestResult.data?.version ?? null;
    url = REPO_URL;
  }

  const latest = normalizeVersion(latestRaw);
  if (!latest) throw updateError("invalid", "Could not parse latest version");

  const diff = compareVersions(latest, current);
  const status = diff > 0 ? "update-available" : diff < 0 ? "ahead" : "up-to-date";
  return {
    status,
    currentVersion: current,
    latestVersion: latest,
    url,
    publishedAt,
    checkedAt: Date.now(),
  };
}

export function describeUpdateError(error) {
  switch (error?.code) {
    case "timeout":
      return "زمان بررسی تمام شد. اتصال اینترنت را بررسی کن.";
    case "network":
      return "برای بررسی بروزرسانی نیاز به اینترنت است.";
    case "rate-limit":
      return "محدودیت موقت GitHub فعال شد. کمی بعد دوباره امتحان کن.";
    case "http":
      return "دسترسی به مخزن GitHub انجام نشد.";
    default:
      return "بررسی بروزرسانی انجام نشد. دوباره تلاش کن.";
  }
}

export function normalizeHost(urlOrHost) {
  if (typeof urlOrHost !== "string") return "";
  const trimmed = urlOrHost.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    if (trimmed.includes("://")) {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return parsed.hostname.toLowerCase();
    }
  } catch {
    return "";
  }
  return trimmed.replace(/\.+$/, "");
}

export function isHostDisabled(host, disabledHosts) {
  const normalized = normalizeHost(host);
  if (!normalized || !Array.isArray(disabledHosts)) return false;
  return disabledHosts.some(entry => normalizeHost(entry) === normalized);
}
