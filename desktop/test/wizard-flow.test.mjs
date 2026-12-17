// The wizard's flow with fake steps: Start runs the install in order and stops at a
// failure, Retry resumes there, a restart resumes from the state file, cancel leaves the
// step pending, and the skip and adopt paths finish setup without blocking the app.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Wizard, INSTALL } = require("../wizard/index.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-flow-"));
const HW = { gpu: "NVIDIA RTX 4090", vramMb: 24564, cuda: true, driver: "610.88", ramBytes: 64 * 1024 ** 3,
             freeBytes: 500 * 1024 ** 3, tier: "vram24", os: "win32" };

function fakeSteps(log, { failOnce } = {}) {
  const steps = { detect: async () => { log.push("detect"); return { hardware: HW }; } };
  for (const id of INSTALL) {
    steps[id] = async () => {
      log.push(id);
      if (failOnce === id) {
        failOnce = null;
        throw Object.assign(new Error("uv pip install stopped with exit code 1."), { detail: "No space left on device" });
      }
      return {};
    };
  }
  return steps;
}

function make(dir, log, opts = {}) {
  const events = [];
  const w = new Wizard({
    stateDir: dir, root: path.join(dir, "app"), emit: (e, x) => events.push([e, x]),
    steps: fakeSteps(log, opts),
    downloadSet: async () => { log.push("download"); return { model: "h3-w4a8" }; },
    smokeRun: opts.smokeRun || (async () => { log.push("smoke"); return { ok: true, image: { filename: "x.png" }, seconds: 3 }; }),
    stats: async () => ({ devices: [] }),
  });
  return { w, events };
}

test("start installs in order, a failure stops it, retry resumes at that step", async () => {
  const dir = tmp();
  const log = [];
  const { w } = make(dir, log, { failOnce: "requirements" });
  await w.install();
  assert.deepEqual(log, ["detect", "uv", "python", "venv", "torch", "comfyui", "requirements"]);
  const v = w.view();
  assert.equal(v.next, "requirements");
  assert.equal(v.lastError.step, "requirements");
  assert.match(w.details(), /No space left on device/);

  log.length = 0;
  await w.install();
  assert.deepEqual(log, ["requirements", "nodes", "launch"]);
  assert.equal(w.view().next, "model");
});

test("a restart resumes from the state file without redoing finished steps", async () => {
  const dir = tmp();
  const log = [];
  await make(dir, log, { failOnce: "torch" }).w.install();
  log.length = 0;
  const again = make(dir, log).w; // a new process reading the same wizard.json
  await again.install();
  assert.deepEqual(log, ["torch", "comfyui", "requirements", "nodes", "launch"]);
});

test("picking a model downloads it, runs the test image, and completes setup", async () => {
  const dir = tmp();
  const log = [];
  const { w } = make(dir, log);
  await w.install();
  assert.equal(w.view().recommendation.primary.id, "h3-w4a8");
  assert.equal(w.launchTarget(), null);
  await w.pickModel("h3-w4a8");
  assert.deepEqual(log.slice(-2), ["download", "smoke"]);
  assert.equal(w.view().complete, true);
  assert.deepEqual(w.launchTarget(), { python: w.p.python, comfyDir: w.p.root });
});

test("a failed test image can be skipped with a warning", async () => {
  const dir = tmp();
  const { w } = make(dir, [], { smokeRun: async () => ({ ok: false, message: "The GPU ran out of memory on the test image.", detail: "OOM" }) });
  await w.install();
  await w.pickModel("h3-w4a8");
  assert.equal(w.view().steps.find((s) => s.id === "smoke").status, "failed");
  w.skipSmoke();
  assert.equal(w.view().complete, true);
  assert.match(w.view().steps.find((s) => s.id === "smoke").warning, /skipped/);
});

test("skipping the model finishes setup without one", async () => {
  const { w } = make(tmp(), []);
  await w.install();
  await w.pickModel(null);
  assert.equal(w.view().complete, true);
});

test("cancel leaves the running step pending, not failed", async () => {
  const dir = tmp();
  const w = new Wizard({
    stateDir: dir, root: path.join(dir, "app"),
    steps: { ...fakeSteps([]), uv: (ctx) => new Promise((_, fail) => ctx.signal.addEventListener("abort",
      () => fail(Object.assign(new Error("Cancelled."), { code: "cancelled" })))) },
  });
  const running = w.install();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.busy(), true);
  w.cancel();
  await running;
  assert.equal(w.view().steps.find((s) => s.id === "uv").status, "pending");
  assert.equal(w.busy(), false);
});

test("adopting an existing ComfyUI installs nothing and uses its Python", () => {
  const { w } = make(tmp(), []);
  w.adoptComfy({ dir: "C:\\Users\\s\\comfyui", python: "C:\\Users\\s\\comfyui\\repo\\venv\\Scripts\\python.exe", kind: "repo" });
  assert.equal(w.view().complete, true);
  assert.deepEqual(w.launchTarget(), { python: "C:\\Users\\s\\comfyui\\repo\\venv\\Scripts\\python.exe", comfyDir: "C:\\Users\\s\\comfyui" });
  const reloaded = make(w.stateDir, []).w; // adoption survives a restart
  assert.ok(reloaded.launchTarget());
});

test("a hand-picked tier overrides detection and survives a restart", async () => {
  const dir = tmp();
  const { w } = make(dir, []);
  await w.detect();
  w.setTier("vram8");
  assert.equal(make(dir, []).w.view().tier, "vram8");
  w.setTier("not-a-tier");
  assert.equal(w.view().tier, "vram8");
});

test("untouched is true only before any step ran", async () => {
  const { w } = make(tmp(), []);
  assert.equal(w.untouched(), true);
  await w.detect();
  assert.equal(w.untouched(), false);
});

test("reset starts over", async () => {
  const { w } = make(tmp(), []);
  await w.install();
  w.reset();
  assert.equal(w.view().next, "detect");
});

test("adopting files after ComfyUI started restarts it before the test image, with real names", async () => {
  const dir = tmp();
  const log = [];
  let up = true;
  let smokeArgs;
  const w = new Wizard({
    stateDir: dir, root: path.join(dir, "app"), steps: fakeSteps(log),
    downloadSet: async () => ({ model: "h3-int8-nvfp4" }),
    smokeRun: async (a) => { smokeArgs = a; return { ok: true, image: {}, seconds: 1 }; },
    stats: async () => (up ? { devices: [] } : null),
    stopComfy: async () => { log.push("stop"); up = false; },
  });
  await w.install();
  w.state.files["qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"] = { status: "done", path: "C:/m/te.safetensors", as: "te.safetensors" };
  w.state.comfyStale = true; // what adoptWeights sets once launch is done
  log.length = 0;
  await w.pickModel("h3-int8-nvfp4");
  assert.deepEqual(log, ["stop", "launch"]);
  assert.equal(w.state.comfyStale, false);
  assert.equal(smokeArgs.files["qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"].as, "te.safetensors");
});

test("the recommendation reports what is left to download for each set", async () => {
  const { w } = make(tmp(), []);
  await w.install();
  const r = w.view().recommendation;
  // nothing on disk: everything is left (the remaining-bytes pick is covered in wizard-models)
  for (const c of [r.primary, ...r.alternatives]) assert.equal(c.remaining, c.bytes);
});
