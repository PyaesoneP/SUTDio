// Model manifest and recommendation: every pinned file is an official, allowlisted,
// checksummed URL; sets are offered by the VRAM and RAM they need; downloads resume per file; and an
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
const { TIERS, tierFor } = require("../wizard/detect.js");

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
    assert.ok(["diffusion_models", "text_encoders", "vae", "checkpoints", "loras", "geometry_estimation"].includes(f.subfolder));
  }
});

test("every set names known files and says what it needs", () => {
  for (const m of Object.values(M.MANIFEST.models)) {
    for (const f of m.files) assert.ok(M.MANIFEST.files[f], f);
    assert.ok(m.licenseUrl.startsWith("https://"));
    assert.ok(m.setup === false || m.needs.length);
    for (const n of m.needs || []) {
      assert.ok(n.vram > 0 && n.ram >= 0);
      if (n.caution) assert.ok(M.MANIFEST.cautions[n.caution], n.caution);
    }
  }
  const keys = TIERS.map((t) => t.key);
  for (const k of [...Object.keys(M.MANIFEST.warnings), ...Object.keys(M.MANIFEST.noFit)]) assert.ok(keys.includes(k), k);
});

// What a real machine is offered, from detection to the cards. RAM is the nominal size less
// what firmware keeps, as the OS reports it.
const offered = (vramGb, ramGb, opts = {}) => {
  const ramBytes = (ramGb - 0.6) * GIB;
  const r = M.recommend(tierFor({ vramMb: vramGb * 1024 - 100, ramBytes, cuda: true }), { ramBytes, ...opts });
  return { ids: [r.primary, ...r.alternatives].filter(Boolean).map((c) => c.id), warning: r.warning };
};
const FLUX = "flux2-klein-4b-fp8";

test("each machine is offered the sets whose needs it meets, H3 first", () => {
  assert.deepEqual(offered(24, 32).ids, ["h3-w4a8", "h3-int8-nvfp4", "h3-int8"]);
  assert.deepEqual(offered(24, 16).ids, ["h3-w4a8", "h3-int8-nvfp4", FLUX]); // its 25 GB encoder needs the RAM
  for (const vram of [16, 12, 8]) {
    assert.deepEqual(offered(vram, 32).ids, ["h3-w4a8", "h3-int8-nvfp4", FLUX], `${vram} GB`);
    assert.deepEqual(offered(vram, 16).ids, [FLUX], `${vram} GB`);
    assert.deepEqual(offered(vram, 8).ids, [FLUX], `${vram} GB`);
    assert.deepEqual(offered(vram, 4).ids, [], `${vram} GB`);
  }
  for (const ram of [32, 16, 8]) assert.deepEqual(offered(6, ram).ids, [FLUX], `6 GB, ${ram} GB RAM`);
  for (const ram of [32, 16]) assert.deepEqual(offered(4, ram).ids, [FLUX], `4 GB, ${ram} GB RAM`);
  assert.deepEqual(offered(4, 8).ids, []);             // only simulated; Windows may not leave enough
  assert.deepEqual(offered(2, 32).ids, []);
});

test("the warning matches what is offered", () => {
  assert.equal(offered(24, 32).warning, null);
  assert.match(offered(12, 32).warning, /32 GB of system RAM/);
  assert.match(offered(16, 16).warning, /FLUX\.2 Klein is offered instead/);
  assert.doesNotMatch(offered(16, 16).warning, /slow|experimental/);
  assert.match(offered(6, 16).warning, /^FLUX\.2 Klein may be slow/);
  for (const [vram, ram] of [[6, 8], [4, 16]]) assert.match(offered(vram, ram).warning, /^FLUX\.2 Klein is experimental.*SSD/);
  assert.match(offered(8, 8).warning, /offered instead.*experimental.*SSD/);
  assert.equal(offered(24, 16).warning, null);
  for (const ram of [12, 8]) {                          // FLUX.2 is only an alternative here
    assert.deepEqual(offered(24, ram).ids, ["h3-w4a8", "h3-int8-nvfp4", FLUX]);
    assert.match(offered(24, ram).warning, /^FLUX\.2 Klein is experimental.*SSD/);
  }
  for (const [vram, ram] of [[8, 4], [6, 4], [4, 8], [2, 32]]) assert.match(offered(vram, ram).warning, /add a model later/);
});

test("a tier picked by hand decides, whatever was detected", () => {
  const ids = (tier, ramGb) => { const r = M.recommend(tier, { ramBytes: ramGb * GIB }); return [r.primary, ...r.alternatives].filter(Boolean).map((c) => c.id); };
  assert.deepEqual(ids("vram8", 64), [FLUX]);          // "under 32 GB RAM" on a 64 GB machine
  assert.equal(ids("vram16", 8)[0], "h3-w4a8");        // "32 GB RAM or more" on a misread one
  assert.deepEqual(ids("low", 64), []);
  assert.deepEqual(ids("nonsense", 64), []);
});

test("recommendation says when the drive is too small", () => {
  const r = M.recommend("vram24", { freeBytes: 20 * GIB });
  assert.equal(r.primary.fits, false);
});

test("candidate status blocks recommendations until validation is recorded", () => {
  assert.equal(M.MANIFEST.models[FLUX].status, "validated");
  const manifest = JSON.parse(JSON.stringify(M.MANIFEST));
  manifest.models[FLUX].status = "candidate";
  assert.ok(!offered(16, 32, { manifest }).ids.includes(FLUX));
  const none = offered(8, 16, { manifest });
  assert.deepEqual(none.ids, []);
  assert.match(none.warning, /add a model later/);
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
  assert.deepEqual(state.files["a.safetensors"], { status: "done", bytes: body.a.length, mtimeMs: fs.statSync(renamed).mtimeMs,
                                                  path: renamed, as: "renamed.safetensors" });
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

test("a same-size corrupt file in models/ is hashed and fetched again, not accepted", async () => {
  const { manifest, body, fetchImpl, requests } = fakeManifest();
  const comfy = path.join(tmp(), "ComfyUI");
  const a = path.join(comfy, "models", "diffusion_models", "a.safetensors");
  fs.mkdirSync(path.dirname(a), { recursive: true });
  fs.writeFileSync(a, Buffer.alloc(body.a.length));                   // right size, wrong bytes
  const state = { files: {} };
  await M.downloadSet({ p: { comfy }, state, fetchImpl }, "set", manifest);
  assert.deepEqual(fs.readFileSync(a), body.a);
  assert.deepEqual(requests.map((u) => path.basename(u)).sort(), ["a.safetensors", "b.safetensors"]);
});

test("a recorded file is trusted while unchanged and hashed again once it changes", async () => {
  const { manifest, body, fetchImpl, requests } = fakeManifest();
  const comfy = path.join(tmp(), "ComfyUI");
  const state = { files: {} };
  await M.downloadSet({ p: { comfy }, state, fetchImpl }, "set", manifest);
  assert.equal(requests.length, 2);
  const a = path.join(comfy, "models", "diffusion_models", "a.safetensors");
  assert.equal(state.files["a.safetensors"].mtimeMs, fs.statSync(a).mtimeMs);
  await M.downloadSet({ p: { comfy }, state, fetchImpl }, "set", manifest);
  assert.equal(requests.length, 2);                                   // unchanged: no hashing, no fetch
  fs.writeFileSync(a, Buffer.alloc(body.a.length));                    // corrupted later, same size
  fs.utimesSync(a, new Date(), new Date(Date.now() + 5000));          // a rewrite's new stamp, even on coarse clocks
  const models = path.join(comfy, "models");
  assert.equal(M.remainingBytes("set", models, manifest, state.files), body.a.length); // the space check allows a refetch
  assert.deepEqual(M.completeSets(models, manifest, state.files), []);
  await M.downloadSet({ p: { comfy }, state, fetchImpl }, "set", manifest);
  assert.equal(M.remainingBytes("set", models, manifest, state.files), 0);
  assert.deepEqual(fs.readFileSync(a), body.a);
  assert.equal(requests.length, 3);
});

test("a record from before checksums were stamped is checked once, then trusted", async () => {
  const { manifest, body, fetchImpl, requests } = fakeManifest();
  const comfy = path.join(tmp(), "ComfyUI");
  for (const [k, sub] of [["a", "diffusion_models"], ["b", "vae"]]) {
    fs.mkdirSync(path.join(comfy, "models", sub), { recursive: true });
    fs.writeFileSync(path.join(comfy, "models", sub, `${k}.safetensors`), body[k]);
  }
  const state = { files: { "a.safetensors": { status: "done", bytes: body.a.length } } };  // old record, no stamp
  await M.downloadSet({ p: { comfy }, state, fetchImpl }, "set", manifest);
  assert.equal(requests.length, 0);                                    // both hashed and matched
  assert.ok(state.files["a.safetensors"].mtimeMs > 0 && state.files["b.safetensors"].mtimeMs > 0);
});

test("a changed file in the student's own folder stops the set and is left alone", async () => {
  const { manifest, body, fetchImpl, requests } = fakeManifest();
  const mine = tmp();
  const own = path.join(mine, "a.safetensors");
  fs.writeFileSync(own, body.a);
  const comfy = path.join(tmp(), "ComfyUI");
  const state = { files: {} };
  await M.adoptFolder({ p: { comfy }, state }, mine, manifest);
  const bad = Buffer.alloc(body.a.length, 7);
  fs.writeFileSync(own, bad);
  fs.utimesSync(own, new Date(), new Date(Date.now() + 5000));         // a different stamp, as any rewrite gives
  await assert.rejects(M.downloadSet({ p: { comfy }, state, fetchImpl }, "set", manifest), /no longer matches its pinned checksum/);
  assert.deepEqual(fs.readFileSync(own), bad);
  assert.equal(requests.length, 0);
});
