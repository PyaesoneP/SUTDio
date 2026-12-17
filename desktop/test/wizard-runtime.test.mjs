// Runtime bootstrap: app folder per OS, pinned uv assets, the CUDA or CPU choice, uv kept
// inside the app folder, and the commands each step runs (with a fake runner).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const R = require("../wizard/runtime.js");
const { allowed } = require("../wizard/download.js");

test("app folder: LOCALAPPDATA on Windows, never roamed", () => {
  assert.equal(R.appRoot("win32", { LOCALAPPDATA: "C:\\Users\\s\\AppData\\Local" }, "C:\\Users\\s"),
               "C:\\Users\\s\\AppData\\Local\\SUTDio");
  assert.equal(R.appRoot("darwin", {}, "/Users/s"), "/Users/s/Library/Application Support/SUTDio");
  assert.equal(R.appRoot("linux", {}, "/home/s"), "/home/s/.local/share/sutdio");
  assert.equal(R.appRoot("linux", { XDG_DATA_HOME: "/data" }, "/home/s"), "/data/sutdio");
});

test("every pinned uv asset has a checksum and an allowlisted URL", () => {
  for (const key of Object.keys(R.PINS.uv.assets)) {
    const [platform, arch] = key.split("-");
    const a = R.uvAsset(platform, arch);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.ok(allowed(a.url), a.url);
    assert.ok(a.url.includes(`/${R.PINS.uv.version}/`));
  }
  assert.equal(R.uvAsset("win32", "ia32"), null);
});

test("PyTorch indexes are on the allowlist", () => {
  assert.ok(allowed(R.PINS.torch.cuda.index));
  assert.ok(allowed(R.PINS.torch.cpu.index));
  assert.ok(allowed(R.PINS.pypi));
});

test("driver comparison", () => {
  assert.equal(R.driverAtLeast("610.88", "580"), true);
  assert.equal(R.driverAtLeast("580.88", "580"), true);
  assert.equal(R.driverAtLeast("576.02", "580"), false);
  assert.equal(R.driverAtLeast("", "580"), false);
  assert.equal(R.driverAtLeast(null, "580"), false);
});

test("CUDA wheels only with a new enough driver; an old driver says why", () => {
  assert.equal(R.torchBuild({ cuda: true, driver: "610.88" }, "win32").kind, "cuda");
  const old = R.torchBuild({ cuda: true, driver: "560.94" }, "win32");
  assert.equal(old.kind, "cpu");
  assert.match(old.note, /560\.94/);
  assert.deepEqual(R.torchBuild({ cuda: false }, "win32"), { kind: "cpu", index: R.PINS.torch.cpu.index, local: "cpu", note: null });
  assert.equal(R.torchBuild({ cuda: false }, "darwin").kind, "mps");
});

test("uv stays inside the app folder and ignores user config", () => {
  const p = R.paths("C:\\A\\SUTDio", "win32");
  const env = R.uvEnv(p, { PATH: "x", VIRTUAL_ENV: "C:\\other", UV_INDEX_URL: "https://mirror.example/simple",
                          PIP_INDEX_URL: "https://mirror.example/simple", uv_extra_index_url: "https://x" });
  assert.equal(env.UV_PYTHON_INSTALL_DIR, "C:\\A\\SUTDio\\python");
  assert.equal(env.UV_PYTHON_PREFERENCE, "only-managed");
  assert.equal(env.UV_NO_CONFIG, "1");
  assert.equal(env.VIRTUAL_ENV, "");
  assert.equal(env.PATH, "x");
  // a student's index settings are dropped, and no default index is set by environment:
  // UV_DEFAULT_INDEX beat --index-url in a real run and installed PyPI's CPU-only torch
  assert.equal(env.UV_INDEX_URL, undefined);
  assert.equal(env.PIP_INDEX_URL, undefined);
  assert.equal(env.uv_extra_index_url, undefined);
  assert.equal(env.UV_DEFAULT_INDEX, undefined);
  assert.equal(p.python, "C:\\A\\SUTDio\\venv\\Scripts\\python.exe");
  assert.equal(R.paths("/a", "linux").python, "/a/venv/bin/python");
});

test("Windows extracts with the system tar, which reads zip", () => {
  assert.equal(R.tarCmd("win32", { SystemRoot: "C:\\Windows" }), "C:\\Windows\\System32\\tar.exe");
  assert.equal(R.tarCmd("linux", {}), "tar");
});

function fakeCtx(outputs = {}) {
  const calls = [];
  const p = R.paths(fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-rt-")));
  const run = async (cmd, args) => {
    calls.push([path.basename(cmd), ...args]);
    const key = Object.keys(outputs).find((k) => args.join(" ").includes(k));
    return key ? outputs[key] : "";
  };
  return { ctx: { p, run, hw: null }, calls };
}

test("python and venv steps: managed Python, aiohttp import checked", async () => {
  const { ctx, calls } = fakeCtx();
  await R.steps.python(ctx);
  await R.steps.venv(ctx);
  assert.deepEqual(calls[0].slice(1), ["python", "install", R.PINS.python, "--no-bin"]);
  assert.deepEqual(calls.at(-1).slice(1), ["-c", "import aiohttp"]);
  assert.ok(calls.some((c) => c.includes("aiohttp") && c.includes("install")));
});

test("torch step pins the build by local version and checks the GPU is visible", async () => {
  if (process.platform === "darwin") return; // macOS always takes the PyPI build
  const ok = fakeCtx({ "import torch": "2.14.1+cu130 True\n" });
  ok.ctx.hw = { cuda: true, driver: "610.88" };
  const r = await R.steps.torch(ok.ctx);
  assert.equal(r.torch, "cuda");
  const args = ok.calls[0];
  assert.equal(args[args.indexOf("--default-index") + 1], R.PINS.torch.cuda.index);
  for (const pkg of R.PINS.torch.packages) assert.ok(args.includes(`${pkg}+cu130`), pkg);

  // what the first real run got: PyPI's CPU build where the CUDA one was asked for
  const wrong = fakeCtx({ "import torch": "2.14.1+cpu False\n" });
  wrong.ctx.hw = { cuda: true, driver: "610.88" };
  await assert.rejects(R.steps.torch(wrong.ctx), /wrong PyTorch build was installed \(2\.14\.1\+cpu\)/);

  const cpu = fakeCtx({ "import torch": "2.14.1+cpu False\n" });
  cpu.ctx.hw = { cuda: false };
  assert.equal((await R.steps.torch(cpu.ctx)).torch, "cpu");
  assert.ok(cpu.calls[0].includes("torch==2.14.1+cpu"));

  const blind = fakeCtx({ "import torch": "2.14.1+cu130 False\n" });
  blind.ctx.hw = { cuda: true, driver: "610.88" };
  await assert.rejects(R.steps.torch(blind.ctx), /cannot see the NVIDIA GPU/);
});

test("runCmd keeps the output tail and reports the exit code", async () => {
  const out = await R.runCmd(process.execPath, ["-e", "console.log('hello')"]);
  assert.match(out, /hello/);
  await assert.rejects(R.runCmd(process.execPath, ["-e", "console.error('boom'); process.exit(3)"]),
                       (e) => /exit code 3/.test(e.message) && /boom/.test(e.detail));
});

test("runCmd stops the child on cancel", async () => {
  const ac = new AbortController();
  const p = R.runCmd(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { signal: ac.signal });
  setTimeout(() => ac.abort(), 200);
  await assert.rejects(p, { code: "cancelled" });
});
