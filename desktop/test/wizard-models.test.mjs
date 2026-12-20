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
const { allowed, WEIGHT_REPOS } = require("../wizard/download.js");
const { TIERS } = require("../wizard/detect.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-models-"));
const GIB = 1024 ** 3;

test("every manifest file is pinned, checksummed and from an official repo", () => {
  for (const [name, f] of Object.entries(M.MANIFEST.files)) {
    assert.ok(allowed(f.url), f.url);
    const repo = new URL(f.url).pathname.slice(1).toLowerCase();
    assert.ok(WEIGHT_REPOS.some((o) => repo.startsWith(o)), `${name} is not from an official repo`);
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

test("validated FLUX.2 is offered only as a 16 GB alternative, never as the primary", () => {
  const id = "flux2-klein-4b-fp8";
  assert.equal(M.MANIFEST.models[id].status, "validated");
  assert.equal(M.MANIFEST.models[id].graph, "flux2-klein-4b");
  assert.equal(M.setBytes(id), 12451817860);
  for (const tier of TIERS) {
    const r = M.recommend(tier.key);
    assert.notEqual(r.primary && r.primary.id, id, `${tier.key} replaces its primary with FLUX.2`);
    assert.equal(r.alternatives.some((card) => card.id === id), tier.key === "vram16", tier.key);
  }
});

test("candidate status blocks recommendations until validation is recorded", () => {
  const id = "flux2-klein-4b-fp8";
  const manifest = JSON.parse(JSON.stringify(M.MANIFEST));
  manifest.models[id].status = "candidate";
  let r = M.recommend("vram16", { manifest });
  assert.ok(![r.primary, ...r.alternatives].filter(Boolean).some((card) => card.id === id));
  manifest.tiers.vram16.primary = id;
  r = M.recommend("vram16", { manifest });
  assert.equal(r.primary, null);
  manifest.tiers.vram16.primary = "h3-w4a8";
  manifest.models[id].status = "validated";
  r = M.recommend("vram16", { manifest });
  assert.ok([r.primary, ...r.alternatives].filter(Boolean).some((card) => card.id === id));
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

test("downloadSet refuses a community weight repository", async () => {
  const { manifest, fetchImpl, requests } = fakeManifest();
  manifest.files["a.safetensors"].url = "https://huggingface.co/community/mirror/a.safetensors";
  const comfy = path.join(tmp(), "ComfyUI");
  await assert.rejects(M.downloadSet({ p: { comfy }, state: { files: {} }, fetchImpl }, "set", manifest),
                       { code: "repo" });
  assert.equal(requests.length, 0);
});

test("remainingBytes counts partial files", () => {
  const { manifest } = fakeManifest();
  const models = path.join(tmp(), "models");
  fs.mkdirSync(path.join(models, "diffusion_models"), { recursive: true });
  fs.writeFileSync(path.join(models, "diffusion_models", "a.safetensors.part"), "A".repeat(1000));
  assert.equal(M.remainingBytes("set", models, manifest), 2000 + 5000);
});

test("adoptFolder recognizes files by hash and uses them in place, copying nothing", async () => {
  const { manifest, body } = fakeManifest();
  const mine = tmp();
  fs.mkdirSync(path.join(mine, "deep", "er"), { recursive: true });
  const renamed = path.join(mine, "deep", "er", "renamed.safetensors");
  fs.writeFileSync(renamed, body.a);                                                   // renamed, same bytes
  fs.writeFileSync(path.join(mine, "fake.safetensors"), Buffer.alloc(body.b.length));  // same size, other bytes
  const comfy = path.join(tmp(), "ComfyUI");
  const state = { files: {} };
  const adopted = await M.adoptFolder({ p: { comfy }, state }, mine, manifest);
  assert.deepEqual(adopted, ["a.safetensors"]);
  assert.deepEqual(state.files["a.safetensors"], { status: "done", bytes: body.a.length, path: renamed, as: "renamed.safetensors" });
  // nothing lands in models/: ComfyUI is pointed at the student's folder instead
  assert.equal(fs.existsSync(path.join(comfy, "models")), false);
  const yaml = fs.readFileSync(path.join(comfy, M.EXTRA_PATHS), "utf8");
  assert.match(yaml, /^sutdio_own_models:$/m);
  assert.ok(yaml.includes(`diffusion_models: ${JSON.stringify(path.dirname(renamed).replaceAll("\\", "/"))}`), yaml);
  assert.ok(!yaml.includes("vae:"));
  // the adopted file counts as present; the look-alike does not
  const models = path.join(comfy, "models");
  assert.equal(M.remainingBytes("set", models, manifest, state.files), body.b.length);
  assert.deepEqual(M.completeSets(models, manifest, state.files), []);
});

test("an adopted file that was moved away counts as missing again", async () => {
  const { manifest, body } = fakeManifest();
  const mine = tmp();
  fs.writeFileSync(path.join(mine, "a.safetensors"), body.a);
  const comfy = path.join(tmp(), "ComfyUI");
  const state = { files: {} };
  await M.adoptFolder({ p: { comfy }, state }, mine, manifest);
  fs.rmSync(path.join(mine, "a.safetensors"));
  assert.equal(M.remainingBytes("set", path.join(comfy, "models"), manifest, state.files), 8000);
});

test("extra paths: one line per folder, several folders per kind, none means no file", () => {
  const files = {
    "minimax_h3_image_pruned_int8_convrot.safetensors": { status: "done", path: "C:\\comfyui-models\\diffusion_models\\minimax_h3_image_pruned_int8_convrot.safetensors" },
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors": { status: "done", path: "D:\\other\\te.safetensors" },
    "minimax_h3_image_vae_fp16.safetensors": { status: "done", bytes: 1 }, // downloaded by setup: no path
  };
  const yaml = M.extraPathsYaml(files);
  assert.ok(yaml.includes('diffusion_models: "C:/comfyui-models/diffusion_models"'));
  assert.ok(yaml.includes('text_encoders: "D:/other"'));
  assert.ok(!yaml.includes("vae"));
  assert.equal(M.extraPathsYaml({}), null);
  const two = M.extraPathsYaml({ ...files, "qwen3vl_32b_minimax_h3_int8_convrot.safetensors": { status: "done", path: "E:/m/te2.safetensors" } });
  assert.ok(two.includes('text_encoders: "D:/other\\nE:/m"'));
});

test("download skips files the student already has and fetches only the rest", async () => {
  const { manifest, body, fetchImpl, requests } = fakeManifest();
  const mine = tmp();
  fs.writeFileSync(path.join(mine, "a.safetensors"), body.a);
  const comfy = path.join(tmp(), "ComfyUI");
  const state = { files: {} };
  await M.adoptFolder({ p: { comfy }, state }, mine, manifest);
  await M.downloadSet({ p: { comfy }, state, fetchImpl }, "set", manifest);
  assert.deepEqual(requests.map((u) => path.basename(u)), ["b.safetensors"]);
  assert.equal(fs.existsSync(path.join(comfy, "models", "diffusion_models", "a.safetensors")), false);
});

test("the set with the least left to download becomes the pick", () => {
  // this laptop's own folder: the int8 model and the 4-bit encoder, no VAE
  const have = new Set(["minimax_h3_image_pruned_int8_convrot.safetensors", "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"]);
  const remaining = (id) => M.setFiles(id).filter((f) => !have.has(f.name)).reduce((n, f) => n + f.size, 0);
  const r = M.recommend("vram8-ram32", { remaining, freeBytes: 10 * GIB });
  assert.equal(r.primary.id, "h3-int8-nvfp4");
  assert.equal(r.primary.remaining, M.MANIFEST.files["minimax_h3_image_vae_fp16.safetensors"].size);
  assert.ok(r.primary.fits);                      // 1.2 GB left fits where 37.8 GB would not
  assert.equal(r.alternatives[0].id, "h3-w4a8");
  assert.equal(r.alternatives[0].fits, false);
  // with nothing on disk the tier's own primary stays first
  assert.equal(M.recommend("vram8-ram32").primary.id, "h3-w4a8");
});
