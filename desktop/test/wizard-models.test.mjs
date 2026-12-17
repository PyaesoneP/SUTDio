// Model manifest and recommendation: every pinned file is an official, allowlisted,
// checksummed URL; tiers map to sets per the spec; downloads resume per file; and an
// existing weights folder is recognized by hash instead of downloaded.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const M = require("../wizard/models.js");
const { allowed } = require("../wizard/download.js");
const { TIERS } = require("../wizard/detect.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-models-"));
const GIB = 1024 ** 3;
// Official owner repositories only (AGENTS.md). A new owner here is a policy change.
const OFFICIAL = ["Comfy-Org/", "MiniMaxAI/", "black-forest-labs/", "ByteDance/", "stable-diffusion-v1-5/"];

test("every manifest file is pinned, checksummed and from an official repo", () => {
  for (const [name, f] of Object.entries(M.MANIFEST.files)) {
    assert.ok(allowed(f.url), f.url);
    const repo = new URL(f.url).pathname.slice(1);
    assert.ok(OFFICIAL.some((o) => repo.startsWith(o)), `${name} is not from an official repo`);
    assert.match(f.url, /\/resolve\/[0-9a-f]{40}\//, `${name} is not pinned to a revision`);
    assert.ok(f.url.endsWith("/" + name));
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(f.size) && f.size > 0);
    assert.ok(["diffusion_models", "text_encoders", "vae", "checkpoints", "loras"].includes(f.subfolder));
  }
});

test("every set names known files and every tier from detect.js has an entry", () => {
  for (const m of Object.values(M.MANIFEST.models)) {
    for (const f of m.files) assert.ok(M.MANIFEST.files[f], f);
    assert.ok(m.licenseUrl.startsWith("https://"));
  }
  for (const t of TIERS) {
    const entry = M.MANIFEST.tiers[t.key];
    assert.ok(entry, t.key);
    for (const id of [entry.primary, ...entry.alternatives].filter(Boolean)) assert.ok(M.MANIFEST.models[id], id);
    if (!entry.primary) assert.ok(entry.warning, `${t.key} has no model and no explanation`);
  }
});

test("recommendation: H3 on big GPUs, the RAM warning up front on 8 GB", () => {
  const big = M.recommend("vram24", { freeBytes: 500 * GIB });
  assert.equal(big.primary.id, "h3-w4a8");
  assert.ok(big.primary.fits);
  assert.ok(big.alternatives.length <= 2);
  const mid = M.recommend("vram8-ram32");
  assert.match(mid.warning, /32 GB of system RAM/);
  assert.equal(M.recommend("low").primary, null);
  assert.equal(M.recommend("nonsense").tier, "nonsense");
});

test("recommendation says when the drive is too small", () => {
  const r = M.recommend("vram24", { freeBytes: 20 * GIB });
  assert.equal(r.primary.fits, false);
});

// a small fake manifest so downloads and adoption run without real weights
function fakeManifest() {
  const body = { a: Buffer.from("A".repeat(3000)), b: Buffer.from("B".repeat(5000)) };
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const manifest = {
    files: {
      "a.safetensors": { url: "https://huggingface.co/Comfy-Org/x/resolve/" + "0".repeat(40) + "/diffusion_models/a.safetensors",
                         sha256: sha(body.a), size: body.a.length, subfolder: "diffusion_models" },
      "b.safetensors": { url: "https://huggingface.co/Comfy-Org/x/resolve/" + "0".repeat(40) + "/vae/b.safetensors",
                         sha256: sha(body.b), size: body.b.length, subfolder: "vae" },
    },
    models: { set: { label: "Set", files: ["a.safetensors", "b.safetensors"], license: "x", licenseUrl: "https://x" } },
    tiers: { low: { primary: "set", alternatives: [] } },
  };
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    const buf = url.endsWith("a.safetensors") ? body.a : body.b;
    return new Response(buf, { status: 200, headers: { "content-length": String(buf.length) } });
  };
  return { manifest, body, fetchImpl, requests };
}

test("downloadSet lands each file in its subfolder and records it", async () => {
  const { manifest, body, fetchImpl, requests } = fakeManifest();
  const comfy = path.join(tmp(), "ComfyUI");
  const state = { files: {} };
  let saves = 0;
  const progress = [];
  const ctx = { p: { comfy }, state, fetchImpl, save: () => saves++, onProgress: (x) => progress.push(x) };
  const r = await M.downloadSet(ctx, "set", manifest);
  assert.equal(r.bytes, 8000);
  assert.deepEqual(fs.readFileSync(path.join(comfy, "models", "vae", "b.safetensors")), body.b);
  assert.equal(state.files["a.safetensors"].status, "done");
  assert.equal(saves, 2);
  assert.equal(progress.at(-1).overall, 8000);
  assert.equal(M.remainingBytes("set", path.join(comfy, "models"), manifest), 0);

  await M.downloadSet(ctx, "set", manifest); // a resume after completion fetches nothing
  assert.equal(requests.length, 2);
});

test("remainingBytes counts partial files", () => {
  const { manifest } = fakeManifest();
  const models = path.join(tmp(), "models");
  fs.mkdirSync(path.join(models, "diffusion_models"), { recursive: true });
  fs.writeFileSync(path.join(models, "diffusion_models", "a.safetensors.part"), "A".repeat(1000));
  assert.equal(M.remainingBytes("set", models, manifest), 2000 + 5000);
});

test("adoptFolder recognizes files by hash, links them, and leaves look-alikes", async () => {
  const { manifest, body } = fakeManifest();
  const mine = tmp();
  fs.mkdirSync(path.join(mine, "deep", "er"), { recursive: true });
  fs.writeFileSync(path.join(mine, "deep", "er", "renamed.safetensors"), body.a);    // renamed, same bytes
  fs.writeFileSync(path.join(mine, "fake.safetensors"), Buffer.alloc(body.b.length)); // same size, other bytes
  const comfy = path.join(tmp(), "ComfyUI");
  const state = { files: {} };
  const adopted = await M.adoptFolder({ p: { comfy }, state }, mine, manifest);
  assert.deepEqual(adopted, ["a.safetensors"]);
  assert.deepEqual(fs.readFileSync(path.join(comfy, "models", "diffusion_models", "a.safetensors")), body.a);
  assert.ok(fs.existsSync(path.join(mine, "deep", "er", "renamed.safetensors"))); // source untouched
  assert.equal(fs.existsSync(path.join(comfy, "models", "vae", "b.safetensors")), false);
  assert.deepEqual(M.completeSets(path.join(comfy, "models"), manifest), []);
});
