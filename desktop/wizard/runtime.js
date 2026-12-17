// Runtime bootstrap for the setup wizard (docs/wizard-spec.md phase 1 steps 1 to 4,
// issue #19): the pinned uv binary, a private CPython from uv, a venv, then PyTorch.
// Everything lives under the app folder (appRoot). Nothing touches PATH, the registry or
// a system Python, and nothing needs admin rights. Every step is safe to run again.
"use strict";

const { spawn, execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { download } = require("./download");
const PINS = require("./pins.json");

const UV_RELEASES = "https://github.com/astral-sh/uv/releases/download";
const TAIL = 4000;

// %LOCALAPPDATA%\SUTDio on Windows (the spec's private app folder; not roamed),
// ~/Library/Application Support/SUTDio on macOS, $XDG_DATA_HOME/sutdio on Linux.
function appRoot(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === "win32") return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local"), "SUTDio");
  if (platform === "darwin") return path.posix.join(home, "Library", "Application Support", "SUTDio");
  return path.posix.join(env.XDG_DATA_HOME || path.posix.join(home, ".local", "share"), "sutdio");
}

function paths(root, platform = process.platform) {
  const win = platform === "win32";
  const p = win ? path.win32 : path.posix;
  return {
    root,
    cache: p.join(root, "cache"),
    uvDir: p.join(root, "uv"),
    uv: p.join(root, "uv", win ? "uv.exe" : "uv"),
    pythons: p.join(root, "python"),
    venv: p.join(root, "venv"),
    python: p.join(root, "venv", win ? "Scripts" : "bin", win ? "python.exe" : "python"),
    comfy: p.join(root, "ComfyUI"),
  };
}

function uvAsset(platform = process.platform, arch = process.arch, pins = PINS) {
  const a = pins.uv.assets[`${platform}-${arch}`];
  if (!a) return null;
  return { ...a, url: `${UV_RELEASES}/${pins.uv.version}/${a.file}` };
}

function driverAtLeast(version, min) {
  const a = String(version || "").split(".").map(Number);
  const b = String(min).split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (Number.isNaN(x)) return false;
    if (x !== y) return x > y;
  }
  return true;
}

// Which PyTorch build to install. CUDA needs an NVIDIA driver new enough for the pinned
// CUDA version; an older driver gets CPU wheels and a note asking for a driver update.
// macOS takes the PyPI wheels, which carry Apple's Metal backend.
function torchBuild(hw, platform = process.platform, pins = PINS) {
  if (platform === "darwin") return { kind: "mps", index: pins.pypi, local: null, note: null };
  if (hw && hw.cuda && driverAtLeast(hw.driver, pins.torch.cuda.minDriver)) {
    return { kind: "cuda", index: pins.torch.cuda.index, local: pins.torch.cuda.local, note: null };
  }
  const note = hw && hw.cuda
    ? `Your NVIDIA driver (${hw.driver || "unknown version"}) is older than ${pins.torch.cuda.minDriver}, so SUTDio ` +
      "installs the slower CPU build. Update the driver from nvidia.com, then run setup again."
    : null;
  return { kind: "cpu", index: pins.torch.cpu.index, local: pins.torch.cpu.local, note };
}

// The pinned packages with the build's local version (torch==2.14.1+cu130). PyPI's Windows
// wheel is the CPU build under the bare version, so a bare pin is already satisfied by the
// wrong build and a retry would keep it; the local tag makes uv replace it.
function torchSpecs(build, pins = PINS) {
  return pins.torch.packages.map((spec) => (build.local ? `${spec}+${build.local}` : spec));
}

// uv settings that keep it inside the app folder: managed Pythons only (never a system
// one), no shims on PATH, its own cache, and no user config. Index settings from the
// student's environment (UV_INDEX_URL, PIP_INDEX_URL and the like) are dropped, so PyPI is
// the default index and each call that needs another one passes --default-index itself.
// Setting UV_DEFAULT_INDEX here instead would win over that flag and install PyPI's
// CPU-only Windows torch in place of the CUDA build.
function uvEnv(p, base = process.env) {
  const clean = Object.fromEntries(Object.entries(base).filter(([k]) => !/^(UV|PIP)_/i.test(k)));
  return {
    ...clean,
    UV_PYTHON_INSTALL_DIR: p.pythons,
    UV_PYTHON_PREFERENCE: "only-managed",
    UV_PYTHON_DOWNLOADS: "manual",
    UV_CACHE_DIR: path.join(p.cache, "uv"),
    UV_NO_MODIFY_PATH: "1",
    UV_NO_CONFIG: "1", // a student's own uv.toml must not redirect indexes
    VIRTUAL_ENV: "",
  };
}

// Run a command, keep the tail of its output for Copy details, stop it on cancel.
function runCmd(cmd, args, { env, cwd, signal, onLine } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { env, cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const take = (d) => {
      const text = String(d);
      tail = (tail + text).slice(-TAIL);
      if (onLine) for (const line of text.split(/\r?\n/)) if (line.trim()) onLine(line.trim());
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const stop = () => {
      if (process.platform === "win32" && child.pid) execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], () => {});
      else child.kill();
    };
    if (signal) {
      if (signal.aborted) stop();
      signal.addEventListener("abort", stop, { once: true });
    }
    child.on("error", (e) => fail(Object.assign(new Error(`Could not run ${path.basename(cmd)}: ${e.message}`), { detail: tail })));
    child.on("close", (code) => {
      if (signal) signal.removeEventListener("abort", stop);
      if (signal && signal.aborted) return fail(Object.assign(new Error("Cancelled."), { code: "cancelled", detail: tail }));
      if (code === 0) return done(tail);
      fail(Object.assign(new Error(`${path.basename(cmd)} ${args[0] || ""} stopped with exit code ${code}.`), { detail: tail }));
    });
  });
}

// The tar Windows ships (bsdtar, reads zip) by full path, so a Git or MSYS tar earlier on
// PATH, which cannot read zip, is never picked up.
function tarCmd(platform = process.platform, env = process.env) {
  return platform === "win32" ? path.win32.join(env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return full;
    if (entry.isDirectory()) {
      const hit = findFile(full, name);
      if (hit) return hit;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------- steps
// Each step takes ctx = { p, hw, state, signal, onProgress, onLine, run, fetchImpl } and
// returns what the state file should remember about it.

async function stepUv(ctx) {
  const asset = uvAsset();
  if (!asset) throw new Error(`SUTDio setup does not support ${process.platform} on ${process.arch} yet.`);
  const archive = path.join(ctx.p.cache, asset.file);
  await download({ url: asset.url, dest: archive, sha256: asset.sha256, signal: ctx.signal,
                   onProgress: ctx.onProgress, fetchImpl: ctx.fetchImpl });
  const stage = `${ctx.p.uvDir}.new`;
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  await ctx.run(tarCmd(), ["-xf", archive, "-C", stage], { signal: ctx.signal });
  const exe = process.platform === "win32" ? "uv.exe" : "uv";
  const found = findFile(stage, exe);
  if (!found) throw new Error(`The uv download did not contain ${exe}.`);
  fs.rmSync(ctx.p.uvDir, { recursive: true, force: true });
  fs.mkdirSync(ctx.p.uvDir, { recursive: true });
  fs.renameSync(found, ctx.p.uv);
  fs.rmSync(stage, { recursive: true, force: true });
  if (process.platform !== "win32") fs.chmodSync(ctx.p.uv, 0o755);
  const version = (await ctx.run(ctx.p.uv, ["--version"], { signal: ctx.signal })).trim();
  return { uv: PINS.uv.version, detail: version };
}

async function stepPython(ctx) {
  await ctx.run(ctx.p.uv, ["python", "install", PINS.python, "--no-bin"],
                { env: uvEnv(ctx.p), signal: ctx.signal, onLine: ctx.onLine });
  return { python: PINS.python };
}

// The venv also gets aiohttp, which server.py needs, and is checked by importing it:
// a venv that cannot import aiohttp is not done, whatever uv said.
async function stepVenv(ctx) {
  const env = uvEnv(ctx.p);
  await ctx.run(ctx.p.uv, ["venv", "--python", PINS.python, "--allow-existing", ctx.p.venv],
                { env, signal: ctx.signal, onLine: ctx.onLine });
  await ctx.run(ctx.p.uv, ["pip", "install", "--python", ctx.p.python, "aiohttp"],
                { env, signal: ctx.signal, onLine: ctx.onLine });
  await ctx.run(ctx.p.python, ["-c", "import aiohttp"], { signal: ctx.signal });
  return {};
}

async function stepTorch(ctx) {
  const build = torchBuild(ctx.hw);
  await ctx.run(ctx.p.uv, ["pip", "install", "--python", ctx.p.python,
                           "--default-index", build.index, ...torchSpecs(build)],
                { env: uvEnv(ctx.p), signal: ctx.signal, onLine: ctx.onLine });
  const probe = "import torch; print(torch.__version__, torch.cuda.is_available())";
  const out = (await ctx.run(ctx.p.python, ["-c", probe], { signal: ctx.signal })).trim();
  if (build.local && !out.split(/\s+/)[0].endsWith(`+${build.local}`)) {
    throw Object.assign(new Error(`The wrong PyTorch build was installed (${out.split(/\s+/)[0]}). Retry replaces it.`),
                        { detail: out });
  }
  if (build.kind === "cuda" && !/\bTrue$/.test(out)) {
    throw Object.assign(new Error("PyTorch's CUDA build is installed, but it cannot see the NVIDIA GPU. " +
                                  "Update the NVIDIA driver, then retry."), { detail: out });
  }
  return { torch: build.kind, note: build.note, detail: out };
}

module.exports = {
  PINS, appRoot, paths, uvAsset, tarCmd, torchSpecs, driverAtLeast, torchBuild, uvEnv, runCmd,
  steps: { uv: stepUv, python: stepPython, venv: stepVenv, torch: stepTorch },
};
