// ComfyUI install: pinned archives on the allowlist, a repin that keeps models and outputs,
// the launch readiness check, and the read-only search for an existing install.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const C = require("../wizard/comfyui.js");
const R = require("../wizard/runtime.js");
const { allowed } = require("../wizard/download.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-comfy-"));

test("pinned archives are on the allowlist with checksums", () => {
  const pins = [R.PINS.comfyui, ...R.PINS.nodes];
  for (const pin of pins) {
    assert.match(pin.commit, /^[0-9a-f]{40}$/);
    assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  }
  assert.ok(allowed(C.archiveUrl("comfyanonymous/ComfyUI", R.PINS.comfyui.commit)));
  assert.ok(R.PINS.nodes.some((n) => n.name === "ComfyUI-GGUF"));
});

// a fake codeload serving a real tar.gz built from `files` under one top-level folder
function fakeArchive(files) {
  const work = tmp();
  const top = path.join(work, "ComfyUI-abc");
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(top, name)), { recursive: true });
    fs.writeFileSync(path.join(top, name), text);
  }
  const tgz = path.join(work, "a.tar.gz");
  execFileSync(R.tarCmd(), ["-czf", tgz, "-C", work, "ComfyUI-abc"]);
  const body = fs.readFileSync(tgz);
  const sha256 = crypto.createHash("sha256").update(body).digest("hex");
  const fetchImpl = async () => new Response(body, { status: 200, headers: { "content-length": String(body.length) } });
  return { sha256, fetchImpl };
}

test("installArchive lands the source and keeps models and outputs on a repin", async () => {
  const p = R.paths(tmp());
  const run = (cmd, args) => R.runCmd(cmd, args);
  const v1 = fakeArchive({ "main.py": "v1", "comfy/old.py": "x" });
  const ctx = { p, run, fetchImpl: v1.fetchImpl };
  assert.equal(await C.installArchive(ctx, { repo: "comfyanonymous/ComfyUI", commit: "a".repeat(40), sha256: v1.sha256,
                                             dest: p.comfy, keep: ["models", "output"] }), true);
  assert.equal(fs.readFileSync(path.join(p.comfy, "main.py"), "utf8"), "v1");
  fs.mkdirSync(path.join(p.comfy, "models", "vae"), { recursive: true });
  fs.writeFileSync(path.join(p.comfy, "models", "vae", "student.safetensors"), "weights");

  // the same pin again does nothing
  assert.equal(await C.installArchive(ctx, { repo: "comfyanonymous/ComfyUI", commit: "a".repeat(40), sha256: v1.sha256,
                                             dest: p.comfy, keep: ["models"] }), false);

  const v2 = fakeArchive({ "main.py": "v2", "models/vae/put_vae_here": "" });
  await C.installArchive({ ...ctx, fetchImpl: v2.fetchImpl },
                         { repo: "comfyanonymous/ComfyUI", commit: "b".repeat(40), sha256: v2.sha256,
                           dest: p.comfy, keep: ["models", "output"] });
  assert.equal(fs.readFileSync(path.join(p.comfy, "main.py"), "utf8"), "v2");
  assert.equal(fs.existsSync(path.join(p.comfy, "comfy", "old.py")), false);        // stale code is gone
  assert.ok(fs.existsSync(path.join(p.comfy, "models", "vae", "student.safetensors"))); // downloads stay
});

test("describeDevice reads the device torch actually uses", () => {
  const stats = { devices: [{ name: "cuda:0 NVIDIA GeForce RTX 4070 : cudaMallocAsync", type: "cuda", vram_total: 12878086144 }] };
  assert.deepEqual(C.describeDevice(stats), { device: stats.devices[0].name, type: "cuda", vramMb: 12282 });
  assert.deepEqual(C.describeDevice({}), { device: "unknown", vramMb: 0 });
});

function fakeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.unref = () => {};
  child.kill = () => { child.killed = true; };
  return child;
}

test("launch refuses to run over a ComfyUI that is already up", async () => {
  const ctx = { p: R.paths(tmp()) };
  await assert.rejects(C.steps.launch(ctx, { statsImpl: async () => ({ devices: [] }) }), /already running on port 8188/);
});

test("launch waits for /system_stats and reports the device", async () => {
  const ctx = { p: R.paths(tmp()) };
  fs.mkdirSync(ctx.p.root, { recursive: true });
  let polls = 0;
  const statsImpl = async () => (++polls >= 3 ? { devices: [{ name: "cpu", type: "cpu", vram_total: 0 }] } : null);
  let spawned;
  const spawnImpl = (cmd, args, opts) => { spawned = { cmd, args, opts }; return fakeChild(); };
  const r = await C.steps.launch(ctx, { statsImpl, spawnImpl, readyMs: 10000 });
  assert.equal(r.device, "cpu");
  assert.equal(spawned.cmd, ctx.p.python);
  assert.equal(spawned.opts.cwd, ctx.p.comfy);
  assert.ok(spawned.args.includes("--fp16-intermediates"));
});

test("launch quotes the log when ComfyUI dies while starting", async () => {
  const ctx = { p: R.paths(tmp()) };
  fs.mkdirSync(ctx.p.root, { recursive: true });
  fs.writeFileSync(path.join(ctx.p.root, "comfyui.log"), "ModuleNotFoundError: No module named 'av'\n");
  const child = fakeChild();
  const spawnImpl = () => { setTimeout(() => child.emit("exit", 1), 10); return child; };
  await assert.rejects(C.steps.launch(ctx, { statsImpl: async () => null, spawnImpl, readyMs: 10000 }),
                       (e) => /stopped while starting/.test(e.message) && /No module named 'av'/.test(e.detail));
});

test("findExisting finds the old default and the portable build, read only", () => {
  const home = "C:\\Users\\s";
  const have = new Set([
    "C:\\Users\\s\\comfyui\\repo\\venv\\Scripts\\python.exe", "C:\\Users\\s\\comfyui\\repo\\main.py",
    "C:\\Users\\s\\Downloads\\ComfyUI_windows_portable\\python_embeded\\python.exe",
    "C:\\Users\\s\\Downloads\\ComfyUI_windows_portable\\ComfyUI\\main.py",
  ]);
  const found = C.findExisting(home, "win32", (f) => have.has(f));
  assert.deepEqual(found.map((f) => f.kind), ["repo", "portable"]);
  assert.deepEqual(C.findExisting("/home/s", "linux", () => false), []);
});

test("requirements are installed with the torch build pinned by its tag", async () => {
  if (process.platform === "darwin") return; // the PyPI build there carries no tag
  const p = R.paths(tmp());
  const calls = [];
  const ctx = { p, hw: { cuda: true, driver: "610.88" }, run: async (cmd, args) => { calls.push(args); return ""; } };
  await C.steps.requirements(ctx);
  const args = calls[0];
  const constraints = fs.readFileSync(args[args.indexOf("--constraint") + 1], "utf8");
  for (const pkg of R.PINS.torch.packages) assert.ok(constraints.includes(`${pkg}+cu130`), constraints);
});

test("inspectFolder knows the three layouts Start ComfyUI can launch", () => {
  const has = (list) => (f) => list.includes(f);
  assert.equal(C.inspectFolder("D:\\CU", "win32", has(["D:\\CU\\python_embeded\\python.exe", "D:\\CU\\ComfyUI\\main.py"])).kind, "portable");
  assert.equal(C.inspectFolder("/c", "linux", has(["/c/repo/venv/bin/python", "/c/repo/main.py"])).kind, "repo");
  assert.equal(C.inspectFolder("/c", "linux", has(["/c/venv/bin/python", "/c/ComfyUI/main.py"])).kind, "sutdio");
  assert.equal(C.inspectFolder("/c", "linux", has(["/c/venv/bin/python"])), null);
});
