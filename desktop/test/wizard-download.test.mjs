// The wizard downloader against a fake fetch: allowlist on every hop, Range resume,
// checksum before rename, and a cancel that keeps the partial file.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { allowed, repoAllowed, download, ALLOWED, WEIGHT_REPOS } = require("../wizard/download.js");

const BODY = Buffer.from("weights ".repeat(5000));
const SHA = crypto.createHash("sha256").update(BODY).digest("hex");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-dl-"));

// A server for one file that honors Range, with optional redirects and failure modes.
function fakeServer({ redirectTo, ignoreRange = false, failAfter } = {}) {
  const seen = [];
  const impl = async (url, { headers }) => {
    seen.push({ url, range: headers.range });
    if (redirectTo && !url.startsWith(redirectTo)) {
      return new Response(null, { status: 302, headers: { location: redirectTo + "/blob" } });
    }
    let start = 0;
    const m = /bytes=(\d+)-/.exec(headers.range || "");
    if (m && !ignoreRange) start = Number(m[1]);
    if (start >= BODY.length) return new Response(null, { status: 416 });
    const slice = BODY.subarray(start);
    let sent = false;
    const stream = new ReadableStream({
      pull(ctl) {
        if (failAfter !== undefined) { // some bytes, then the connection drops
          if (sent) return ctl.error(new Error("connection reset"));
          sent = true;
          return ctl.enqueue(slice.subarray(0, failAfter));
        }
        ctl.enqueue(slice);
        ctl.close();
      },
    });
    return new Response(stream, {
      status: start ? 206 : 200,
      headers: { "content-length": String(slice.length) },
    });
  };
  return { impl, seen };
}

test("allowlist: https on listed hosts only", () => {
  assert.equal(allowed("https://huggingface.co/Comfy-Org/x/resolve/main/a.safetensors"), true);
  assert.equal(allowed("https://download.pytorch.org/whl/cu128"), true);
  assert.equal(allowed("http://huggingface.co/a"), false);        // no plain http
  assert.equal(allowed("https://hf-mirror.com/a"), false);        // mirrors are not official sources
  assert.equal(allowed("https://huggingface.co.evil.example/a"), false);
  assert.equal(allowed("https://user:pw@huggingface.co/a"), false);
  assert.equal(allowed("not a url"), false);
  assert.equal(allowed("https://huggingface.co:8443/a"), false);
  // Hugging Face's regional CDN hosts, as its redirects really answer
  assert.equal(allowed("https://us.aws.cdn.hf.co/xet-bridge-us/abc"), true);
  assert.equal(allowed("https://cas-bridge.xethub.hf.co/abc"), true);
  assert.equal(allowed("https://cdn-lfs-us-1.huggingface.co/abc"), true);
  assert.equal(allowed("https://evilhf.co/abc"), false);           // a suffix match needs the dot
  assert.equal(allowed("https://hf.co.evil.example/abc"), false);
  assert.ok(ALLOWED.every((h) => h === h.toLowerCase()));
});

test("weight sources require an approved owner prefix", () => {
  assert.equal(repoAllowed("https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8/resolve/main/model.safetensors"), true);
  assert.equal(repoAllowed("https://huggingface.co/Comfy-Org/flux2-klein-4B/resolve/main/model.safetensors"), true);
  assert.equal(repoAllowed("https://huggingface.co/community/mirror/model.safetensors"), false);
  assert.equal(repoAllowed("https://huggingface.co/Comfy-Org.evil/model.safetensors"), false);
  assert.equal(repoAllowed("https://example.com/Comfy-Org/model.safetensors"), false);
});

test("weight downloads reject an unapproved repository before fetching", async () => {
  const { impl, seen } = fakeServer();
  await assert.rejects(download({
    url: "https://huggingface.co/community/mirror/model.safetensors",
    dest: path.join(tmp(), "m.safetensors"), sha256: SHA, repos: WEIGHT_REPOS, fetchImpl: impl,
  }), { code: "repo" });
  assert.equal(seen.length, 0);
});

test("approved weight downloads still follow allowed CDN redirects", async () => {
  const { impl } = fakeServer({ redirectTo: "https://cdn-lfs.huggingface.co" });
  const dest = path.join(tmp(), "m.safetensors");
  await download({
    url: "https://huggingface.co/Comfy-Org/x/resolve/main/model.safetensors",
    dest, sha256: SHA, repos: WEIGHT_REPOS, fetchImpl: impl,
  });
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test("refuses a URL outside the allowlist before any request", async () => {
  const { impl, seen } = fakeServer();
  await assert.rejects(download({ url: "https://example.com/model.safetensors", dest: path.join(tmp(), "m"), sha256: SHA, fetchImpl: impl }),
                       { code: "host" });
  assert.equal(seen.length, 0);
});

test("refuses a redirect to a host outside the allowlist", async () => {
  const { impl, seen } = fakeServer({ redirectTo: "https://evil.example" });
  const dest = path.join(tmp(), "m");
  await assert.rejects(download({ url: "https://huggingface.co/x", dest, sha256: SHA, fetchImpl: impl }), { code: "host" });
  assert.equal(seen.length, 1);
  assert.equal(fs.existsSync(dest), false);
});

test("follows an allowed redirect and verifies the file", async () => {
  const { impl } = fakeServer({ redirectTo: "https://cdn-lfs.huggingface.co" });
  const dest = path.join(tmp(), "sub", "m.safetensors");
  const progress = [];
  const r = await download({ url: "https://huggingface.co/x", dest, sha256: SHA, fetchImpl: impl, onProgress: (p) => progress.push(p) });
  assert.equal(r.bytes, BODY.length);
  assert.deepEqual(fs.readFileSync(dest), BODY);
  assert.equal(fs.existsSync(dest + ".part"), false);
  assert.equal(progress.at(-1).done, BODY.length);
});

test("resumes a partial file with a Range request", async () => {
  const { impl, seen } = fakeServer();
  const dest = path.join(tmp(), "m");
  fs.writeFileSync(dest + ".part", BODY.subarray(0, 1234));
  const r = await download({ url: "https://huggingface.co/x", dest, sha256: SHA, fetchImpl: impl });
  assert.equal(seen[0].range, "bytes=1234-");
  assert.equal(r.resumed, true);
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test("starts over when the server ignores Range", async () => {
  const { impl } = fakeServer({ ignoreRange: true });
  const dest = path.join(tmp(), "m");
  fs.writeFileSync(dest + ".part", BODY.subarray(0, 999));
  await download({ url: "https://huggingface.co/x", dest, sha256: SHA, fetchImpl: impl });
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test("a complete part file answered with 416 is verified, not re-fetched", async () => {
  const { impl } = fakeServer();
  const dest = path.join(tmp(), "m");
  fs.writeFileSync(dest + ".part", BODY);
  await download({ url: "https://huggingface.co/x", dest, sha256: SHA, fetchImpl: impl });
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test("a checksum mismatch deletes the part and never lands the file", async () => {
  const { impl } = fakeServer();
  const dest = path.join(tmp(), "m");
  await assert.rejects(download({ url: "https://huggingface.co/x", dest, sha256: "0".repeat(64), fetchImpl: impl }),
                       { code: "checksum" });
  assert.equal(fs.existsSync(dest), false);
  assert.equal(fs.existsSync(dest + ".part"), false);
});

test("a dropped connection keeps the partial file for the next attempt", async () => {
  const dest = path.join(tmp(), "m");
  await assert.rejects(download({ url: "https://huggingface.co/x", dest, sha256: SHA, fetchImpl: fakeServer({ failAfter: 4000 }).impl }),
                       { code: "network" });
  assert.equal(fs.statSync(dest + ".part").size, 4000);
  const { impl, seen } = fakeServer();
  await download({ url: "https://huggingface.co/x", dest, sha256: SHA, fetchImpl: impl });
  assert.equal(seen[0].range, "bytes=4000-");
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test("an existing verified file is not downloaded again", async () => {
  const { impl, seen } = fakeServer();
  const dest = path.join(tmp(), "m");
  fs.writeFileSync(dest, BODY);
  await download({ url: "https://huggingface.co/x", dest, sha256: SHA, fetchImpl: impl });
  assert.equal(seen.length, 0);
});

test("a missing or malformed checksum is refused", async () => {
  await assert.rejects(download({ url: "https://huggingface.co/x", dest: path.join(tmp(), "m"), sha256: "" }), { code: "manifest" });
});
