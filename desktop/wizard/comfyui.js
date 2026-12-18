// ComfyUI install for the setup wizard (docs/wizard-spec.md phase 1 steps 5 to 8, issue
// #18): the pinned ComfyUI source, its requirements, the pinned custom nodes, then a
// headless launch that must answer /system_stats. It writes only inside the app folder;
// an existing ComfyUI elsewhere is never modified (findExisting only reads).
"use strict";

const { spawn, execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const { download } = require("./download");
const { PINS, uvEnv, tarCmd, torchBuild, torchSpecs } = require("./runtime");

const COMFY_PORT = 8188;
const READY_MS = 180000; // the first start compiles and caches a lot; later starts are quick
// The flags server.py's Start ComfyUI uses, so the wizard tests the same configuration.
const FLAGS = ["--disable-pinned-memory", "--fp16-intermediates", "--fast-disk"];
const PIN_FILE = ".sutdio-pin";

const archiveUrl = (repo, commit) => `https://codeload.github.com/${repo}/tar.gz/${commit}`;

function pinned(dir, commit) {
  try {
    return fs.readFileSync(path.join(dir, PIN_FILE), "utf8").trim() === commit;
  } catch {
    return false;
  }
}

// Download a source archive at a pinned commit and put its one top-level folder at
// `dest`. Files the archive does not carry (models, outputs, custom_nodes) are kept, so a
// repin never deletes a student's downloads or images.
async function installArchive(ctx, { repo, commit, sha256, dest, keep = [] }) {
  if (pinned(dest, commit)) return false;
  const archive = path.join(ctx.p.cache, `${repo.replace("/", "-")}-${commit}.tar.gz`);
  await download({ url: archiveUrl(repo, commit), dest: archive, sha256, signal: ctx.signal,
                   onProgress: ctx.onProgress, fetchImpl: ctx.fetchImpl });
  const stage = `${dest}.new`;
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  await ctx.run(tarCmd(), ["-xzf", archive, "-C", stage], { signal: ctx.signal });
  const [top] = fs.readdirSync(stage);
  const src = path.join(stage, top);
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(dest)) {
    if (!keep.includes(name)) fs.rmSync(path.join(dest, name), { recursive: true, force: true });
  }
  for (const name of fs.readdirSync(src)) {
    const target = path.join(dest, name);
    if (keep.includes(name) && fs.existsSync(target)) continue;
    fs.renameSync(path.join(src, name), target);
  }
  fs.rmSync(stage, { recursive: true, force: true });
  fs.writeFileSync(path.join(dest, PIN_FILE), commit);
  return true;
}

// Version pins for packages ComfyUI lists unpinned, so its requirements never swap the
// PyTorch build the runtime step chose. The pins carry the build tag (+cu130): a bare
// torch==2.14.1 would also accept PyPI's CPU-only Windows wheel.
function constraintsFile(p, hw) {
  const file = path.join(p.cache, "constraints.txt");
  fs.mkdirSync(p.cache, { recursive: true });
  fs.writeFileSync(file, torchSpecs(torchBuild(hw)).join("\n") + "\n");
  return file;
}

async function pipInstallRequirements(ctx, reqFile) {
  await ctx.run(ctx.p.uv, ["pip", "install", "--python", ctx.p.python,
                           "-r", reqFile, "--constraint", constraintsFile(ctx.p, ctx.hw)],
                { env: uvEnv(ctx.p), signal: ctx.signal, onLine: ctx.onLine });
}

async function stepComfyui(ctx) {
  const c = PINS.comfyui;
  await installArchive(ctx, { repo: "comfyanonymous/ComfyUI", commit: c.commit, sha256: c.sha256,
                              dest: ctx.p.comfy,
                              // extra_model_paths.yaml points at the student's own model folders (models.js)
                              keep: ["models", "custom_nodes", "output", "input", "user", "extra_model_paths.yaml"] });
  return { comfyui: c.tag };
}

async function stepRequirements(ctx) {
  await pipInstallRequirements(ctx, path.join(ctx.p.comfy, "requirements.txt"));
  return {};
}

async function stepNodes(ctx) {
  const done = [];
  for (const node of PINS.nodes) {
    const dest = path.join(ctx.p.comfy, "custom_nodes", node.name);
    await installArchive(ctx, { repo: node.repo, commit: node.commit, sha256: node.sha256, dest });
    const req = path.join(dest, "requirements.txt");
    if (fs.existsSync(req)) await pipInstallRequirements(ctx, req);
    done.push(`${node.name}@${node.commit.slice(0, 7)}`);
  }
  return { nodes: done };
}

// GET /system_stats on ComfyUI's port: the parsed JSON, or null when nothing answers.
async function systemStats(port = COMFY_PORT, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/system_stats`, { signal: AbortSignal.timeout(2000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// The authoritative GPU re-read once ComfyUI is up: the device torch actually uses.
function describeDevice(stats) {
  const dev = stats && Array.isArray(stats.devices) ? stats.devices[0] : null;
  if (!dev) return { device: "unknown", vramMb: 0 };
  return { device: String(dev.name || dev.type || "unknown"), type: dev.type || "",
           vramMb: Math.round((Number(dev.vram_total) || 0) / (1024 * 1024)) };
}

// Start ComfyUI headless and wait for /system_stats. It runs detached with its output in
// <app folder>/comfyui.log, the same as server.py's Start ComfyUI, so it keeps serving the
// app after the wizard closes.
async function stepLaunch(ctx, { port = COMFY_PORT, readyMs = READY_MS, spawnImpl = spawn, statsImpl = systemStats } = {}) {
  if (await statsImpl(port)) {
    throw new Error(`Another ComfyUI is already running on port ${port}. Close it and retry, ` +
                    "or use it instead under Advanced.");
  }
  const log = fs.openSync(path.join(ctx.p.root, "comfyui.log"), "a");
  const child = spawnImpl(ctx.p.python, ["main.py", ...FLAGS, "--port", String(port)], {
    cwd: ctx.p.comfy, detached: true, windowsHide: true, stdio: ["ignore", log, log],
  });
  fs.closeSync(log);
  let exited = null;
  child.on("exit", (code) => { exited = code; });
  child.on("error", (e) => { exited = e.message; });
  child.unref();
  const deadline = Date.now() + readyMs;
  while (Date.now() < deadline) {
    if (ctx.signal && ctx.signal.aborted) {
      child.kill();
      throw Object.assign(new Error("Cancelled."), { code: "cancelled" });
    }
    const stats = await statsImpl(port);
    if (stats) return { pid: child.pid, ...describeDevice(stats) };
    if (exited !== null) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const tail = readTail(path.join(ctx.p.root, "comfyui.log"));
  if (exited === null) child.kill();
  throw Object.assign(new Error(exited !== null
    ? "ComfyUI stopped while starting. The details below show why."
    : `ComfyUI did not answer within ${Math.round(readyMs / 1000)} seconds.`), { detail: tail });
}

function readTail(file, max = 4000) {
  try {
    const text = fs.readFileSync(file, "utf8");
    return text.slice(-max);
  } catch {
    return "";
  }
}

// Stop the ComfyUI the launch step started, then wait until its port stops answering.
// Only that recorded pid is stopped, and only while ComfyUI still answers on the port.
async function stopPid(pid, statsImpl = systemStats, waitMs = 30000) {
  if (!pid) return;
  if (process.platform === "win32") {
    await new Promise((done) => execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => done()));
  } else {
    try { process.kill(-pid); } catch { try { process.kill(pid); } catch { /* already gone */ } }
  }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && (await statsImpl())) await new Promise((r) => setTimeout(r, 500));
}

// ComfyUI installs the advanced "use an existing ComfyUI" path can adopt, read only:
// SUTDio's old default (~/comfyui with repo/venv) and the Windows portable build.
function findExisting(home, platform = process.platform, exists = fs.existsSync) {
  const win = platform === "win32";
  const p = win ? path.win32 : path.posix;
  const found = [];
  const repoPy = p.join(home, "comfyui", "repo", "venv", win ? "Scripts" : "bin", win ? "python.exe" : "python");
  if (exists(repoPy) && exists(p.join(home, "comfyui", "repo", "main.py"))) {
    found.push({ dir: p.join(home, "comfyui"), python: repoPy, kind: "repo" });
  }
  if (win) {
    for (const base of [p.join(home, "ComfyUI_windows_portable"), p.join(home, "Downloads", "ComfyUI_windows_portable")]) {
      const py = p.join(base, "python_embeded", "python.exe");
      if (exists(py) && exists(p.join(base, "ComfyUI", "main.py"))) found.push({ dir: base, python: py, kind: "portable" });
    }
  }
  return found;
}

// A folder the student picked under Advanced: which ComfyUI layout it is, if any. The same
// three layouts server.py's Start ComfyUI knows (comfy_launch), plus nothing else.
function inspectFolder(dir, platform = process.platform, exists = fs.existsSync) {
  const win = platform === "win32";
  const p = win ? path.win32 : path.posix;
  const venvPy = (v) => p.join(v, win ? "Scripts" : "bin", win ? "python.exe" : "python");
  const layouts = [
    { kind: "repo", python: venvPy(p.join(dir, "repo", "venv")), main: p.join(dir, "repo", "main.py") },
    { kind: "sutdio", python: venvPy(p.join(dir, "venv")), main: p.join(dir, "ComfyUI", "main.py") },
  ];
  if (win) layouts.unshift({ kind: "portable", python: p.join(dir, "python_embeded", "python.exe"), main: p.join(dir, "ComfyUI", "main.py") });
  const hit = layouts.find((l) => exists(l.python) && exists(l.main));
  return hit ? { dir, python: hit.python, kind: hit.kind } : null;
}

module.exports = {
  COMFY_PORT, FLAGS, archiveUrl, installArchive, systemStats, describeDevice, findExisting, inspectFolder, stopPid,
  steps: { comfyui: stepComfyui, requirements: stepRequirements, nodes: stepNodes, launch: stepLaunch },
};
