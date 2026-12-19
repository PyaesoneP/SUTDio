// The setup wizard's only way to fetch a file (docs/wizard-spec.md, source allowlist).
// It refuses any host outside ALLOWED, on the first request and on every redirect. Bytes
// land in `<dest>.part`; a later call resumes it with an HTTP Range request. The SHA256 is
// checked over the whole file before it is renamed into place, so a file at `dest` is
// always a verified one. Nothing is uploaded and no user data is sent.
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// Hosts the wizard may download from. Runtime code first, then weights from official
// owner repos only (AGENTS.md). Hugging Face and GitHub serve the bytes from their CDNs
// through redirects, so those CDN hosts are listed too; each is the owner's own storage.
const ALLOWED = [
  "github.com",                              // astral-sh/uv releases, ComfyUI and custom node tags
  "objects.githubusercontent.com",           // GitHub release asset storage
  "release-assets.githubusercontent.com",    // GitHub release asset storage (newer)
  "codeload.github.com",                     // GitHub source archives
  "pypi.org", "files.pythonhosted.org",      // PyPI
  "download.pytorch.org",                    // the official PyTorch wheel index
  "huggingface.co",                          // official model repos (models.json names each one)
];
// Hugging Face serves file bytes from regional CDN hosts that change over time (seen:
// us.aws.cdn.hf.co, cas-bridge.xethub.hf.co, cdn-lfs-us-1.huggingface.co). Both domains
// belong to Hugging Face, so any subdomain of them counts as the owner's own storage.
// Which repository a file comes from is pinned by the first URL, which must be exact.
const ALLOWED_SUFFIXES = [".hf.co", ".huggingface.co"];
// Weight downloads additionally require an approved owner prefix. Adding an owner is a
// policy change. CDN redirects are checked by host only because their paths do not contain
// the Hugging Face repository.
const WEIGHT_REPOS = [
  "comfy-org/", "minimaxai/", "black-forest-labs/", "bytedance/", "stable-diffusion-v1-5/",
];
const MAX_REDIRECTS = 8;

class DownloadError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function allowed(url, hosts = ALLOWED, suffixes = ALLOWED_SUFFIXES) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase();
  return hosts.includes(host) || suffixes.some((s) => host.endsWith(s));
}

function repoAllowed(url, repos = WEIGHT_REPOS) {
  if (!Array.isArray(repos)) return false;
  try {
    const u = new URL(url);
    if (u.hostname.toLowerCase() !== "huggingface.co") return false;
    const pathname = u.pathname.toLowerCase();
    return repos.some((repo) => pathname.startsWith(`/${String(repo).toLowerCase()}`));
  } catch {
    return false;
  }
}

function assertAllowed(url, hosts, repos = null) {
  if (!allowed(url, hosts)) {
    throw new DownloadError("host", `Refused to download from ${safeHost(url)}: it is not on the wizard's source list.`);
  }
  if (repos && !repoAllowed(url, repos)) {
    throw new DownloadError("repo", `Refused to download from ${safeHost(url)}: its repository is not approved for weights.`);
  }
}

function safeHost(url) {
  try {
    return new URL(url).host || "an unknown address";
  } catch {
    return "an unknown address";
  }
}

async function hashFile(file, onBytes) {
  const h = crypto.createHash("sha256");
  await new Promise((done, fail) => {
    fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })
      .on("data", (c) => { h.update(c); if (onBytes) onBytes(c.length); })
      .on("end", done).on("error", fail);
  });
  return h.digest("hex");
}

// Follow redirects by hand so every hop is checked against the allowlist.
async function open(url, headers, signal, hosts, fetchImpl, repos = null) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertAllowed(current, hosts, hop === 0 ? repos : null);
    const res = await fetchImpl(current, { headers, signal, redirect: "manual" });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location"), current).toString();
      if (res.body) await res.body.cancel().catch(() => {});
      continue;
    }
    return res;
  }
  throw new DownloadError("redirects", `Too many redirects while downloading ${safeHost(url)}.`);
}

// Download `url` to `dest`, verifying `sha256` (lowercase hex). Resumes `<dest>.part`.
// onProgress({ done, total }) is called as bytes arrive. `signal` cancels; the partial
// file stays for the next attempt. Returns { path, bytes, resumed }.
async function download({ url, dest, sha256, size, signal, onProgress,
                          hosts = ALLOWED, repos = null, fetchImpl = fetch }) {
  if (!/^[0-9a-f]{64}$/.test(String(sha256 || ""))) {
    throw new DownloadError("manifest", `No valid SHA256 pinned for ${path.basename(dest)}.`);
  }
  assertAllowed(url, hosts, repos);
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  if (fs.existsSync(dest) && (await hashFile(dest)) === sha256) {
    const bytes = fs.statSync(dest).size;
    if (onProgress) onProgress({ done: bytes, total: bytes });
    return { path: dest, bytes, resumed: false };
  }

  const part = `${dest}.part`;
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  if (size && have > size) { fs.rmSync(part); have = 0; }

  let res;
  if (!(size && have === size)) {
    const headers = { "user-agent": "SUTDio-setup" };
    if (have > 0) headers.range = `bytes=${have}-`;
    res = await open(url, headers, signal, hosts, fetchImpl, repos);
    if (res.status === 416) { // the part is already complete, or the server lost track of it
      if (res.body) await res.body.cancel().catch(() => {});
      res = null;
    } else if (res.status === 200 && have > 0) {
      have = 0; // the server ignored Range: start the file over
    } else if (res.status !== 200 && res.status !== 206) {
      if (res.body) await res.body.cancel().catch(() => {});
      throw new DownloadError("http", `The download server answered ${res.status} for ${path.basename(dest)}.`);
    }
  }

  const resumed = have > 0;
  if (res) {
    const len = Number(res.headers.get("content-length")) || 0;
    const total = size || (len ? have + len : 0);
    const out = fs.createWriteStream(part, { flags: have > 0 ? "a" : "w" });
    let done = have;
    try {
      for await (const chunk of res.body) {
        if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
        done += chunk.length;
        if (onProgress) onProgress({ done, total });
      }
    } catch (e) {
      if (signal && signal.aborted) throw new DownloadError("cancelled", "Download cancelled. It will resume where it stopped.");
      throw new DownloadError("network", `The download of ${path.basename(dest)} stopped: ${e.message}. Retry resumes it.`);
    } finally {
      await new Promise((r) => out.end(r));
    }
  }

  const got = await hashFile(part);
  if (got !== sha256) {
    fs.rmSync(part, { force: true }); // a bad file never resumes into another bad file
    throw new DownloadError("checksum", `${path.basename(dest)} did not match its pinned checksum and was deleted. Retry downloads it again.`);
  }
  fs.renameSync(part, dest);
  return { path: dest, bytes: fs.statSync(dest).size, resumed };
}

module.exports = { ALLOWED, ALLOWED_SUFFIXES, WEIGHT_REPOS, allowed, repoAllowed, download, hashFile, DownloadError };
