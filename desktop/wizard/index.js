// The setup wizard's driver: runs the steps in order, saves state.js after every change,
// and reports to the wizard page through `emit`. The page asks for three things in the
// common case (Start, pick a model, Open SUTDio); everything else is under Advanced.
// Electron-free, so the flow is tested in test/wizard-flow.test.mjs with fake steps.
"use strict";

const os = require("os");
const path = require("path");
const State = require("./state");
const detect = require("./detect");
const runtime = require("./runtime");
const comfyui = require("./comfyui");
const models = require("./models");
const smoke = require("./smoke");

const INSTALL = ["uv", "python", "venv", "torch", "comfyui", "requirements", "nodes", "launch"];
const LABELS = {
  detect: "Check this computer",
  uv: "Download the Python installer",
  python: "Install a private Python",
  venv: "Create SUTDio's Python environment",
  torch: "Install PyTorch",
  comfyui: "Download ComfyUI",
  requirements: "Install ComfyUI's packages",
  nodes: "Install ComfyUI add-ons",
  launch: "Start ComfyUI",
  model: "Download the model",
  smoke: "Make a test image",
};

const DEFAULT_STEPS = {
  detect: async (ctx) => ({ hardware: await detect.detect({ target: ctx.p.root }) }),
  ...runtime.steps,
  ...comfyui.steps,
};

class Wizard {
  // stateDir: where wizard.json lives (the shell's userData). root: the app folder for the
  // runtime, ComfyUI and models. emit(event, payload): progress to the page.
  constructor({ stateDir, root = runtime.appRoot(), emit = () => {}, steps = DEFAULT_STEPS,
                smokeRun = smoke.run, downloadSet = models.downloadSet, run = runtime.runCmd,
                stats = comfyui.systemStats, stopComfy = null } = {}) {
    this.stateDir = stateDir;
    this.p = runtime.paths(root);
    this.emit = emit;
    this.steps = steps;
    this.smokeRun = smokeRun;
    this.downloadSet = downloadSet;
    this.run = run;
    this.stats = () => stats();
    // stop the ComfyUI the launch step started (its pid is in the state file)
    this.stopComfy = stopComfy || (() => comfyui.stopPid(this.state.steps.launch.result && this.state.steps.launch.result.pid, stats));
    this.state = State.load(stateDir);
    this.abort = null;
  }

  save() {
    State.save(this.stateDir, this.state);
  }

  busy() {
    return this.abort !== null;
  }

  // Everything the page needs to draw itself.
  view() {
    const s = this.state;
    const hw = s.hardware;
    const tier = s.tierOverride || (hw && hw.tier) || null;
    return {
      steps: State.STEPS.map((id) => ({ id, label: LABELS[id], ...s.steps[id] })),
      next: State.nextStep(s),
      complete: State.complete(s),
      busy: this.busy(),
      hardware: hw ? { ...hw, summary: detect.summary(hw) } : null,
      tier,
      tiers: detect.TIERS.map(({ key, label }) => ({ key, label })),
      recommendation: tier ? models.recommend(tier, {
        ramBytes: hw ? hw.ramBytes : 0,
        freeBytes: hw ? hw.freeBytes : null,
        remaining: (id) => models.remainingBytes(id, this.modelsDir(), models.MANIFEST, s.files),
      }) : null,
      model: s.model,
      adopted: s.adopted || null,
      existing: comfyui.findExisting(os.homedir()),
      lastError: s.lastError,
      root: this.p.root,
    };
  }

  modelsDir() {
    return path.join(this.p.comfy, "models");
  }

  update() {
    this.emit("view", this.view());
  }

  ctx(signal) {
    return {
      p: this.p, hw: this.state.hardware, state: this.state, signal, run: this.run,
      save: () => this.save(),
      onProgress: (x) => this.emit("progress", x),
      onLine: (line) => this.emit("line", line),
    };
  }

  // Run one step: mark it running, then done with what it returned, or failed with a
  // plain sentence plus details. Returns true when it finished.
  async runStep(id, fn) {
    State.setStep(this.state, id, "running");
    this.save();
    this.update();
    try {
      const out = (await fn()) || {};
      if (out.hardware) this.state.hardware = out.hardware;
      const { hardware, ...rest } = out;
      if (id === "torch" || id === "comfyui" || id === "uv") Object.assign(this.state.pins, rest);
      State.setStep(this.state, id, "done", { result: hardware ? { tier: hardware.tier } : rest, finished: new Date().toISOString() });
      this.save();
      this.update();
      return true;
    } catch (e) {
      const cancelled = e.code === "cancelled" || (this.abort && this.abort.signal.aborted);
      State.setStep(this.state, id, cancelled ? "pending" : "failed",
                    cancelled ? {} : { error: e.message || String(e), detail: String(e.detail || e.stack || "").slice(-4000) });
      this.save();
      this.update();
      return false;
    }
  }

  async guard(work) {
    if (this.busy()) return;
    this.abort = new AbortController();
    try {
      await work(this.abort.signal);
    } finally {
      this.abort = null;
      this.update();
    }
  }

  // Preflight only: instant, read only, and run when the page opens.
  async detect() {
    if (this.state.steps.detect.status === "done") return this.update();
    await this.guard(async (signal) => {
      await this.runStep("detect", () => this.steps.detect(this.ctx(signal)));
    });
  }

  // Start (and Retry): every install step not done yet, in order, stopping at a failure.
  async install() {
    await this.guard(async (signal) => {
      for (const id of ["detect", ...INSTALL]) {
        const st = this.state.steps[id].status;
        if (st === "done" || st === "skipped") continue;
        if (!(await this.runStep(id, () => this.steps[id](this.ctx(signal))))) return;
      }
    });
  }

  setTier(key) {
    if (!detect.TIERS.some((t) => t.key === key)) return this.update();
    this.state.tierOverride = key;
    this.save();
    this.update();
  }

  // Pick a model: download it, then make the test image. Null skips both (the app opens
  // without a model; the student can add one later).
  async pickModel(id) {
    await this.guard(async (signal) => {
      if (!id) {
        State.setStep(this.state, "model", "skipped");
        State.setStep(this.state, "smoke", "skipped", { warning: "No model was installed. Add one, then run setup again." });
        this.save();
        return;
      }
      if (!models.MANIFEST.models[id]) return;
      this.state.model = id;
      if (!(await this.runStep("model", () => this.downloadSet(this.ctx(signal), id)))) return;
      await this.runSmoke(signal);
    });
  }

  async runSmoke(signal) {
    await this.runStep("smoke", async () => {
      // ComfyUI reads extra_model_paths.yaml only when it starts: after adopting a folder,
      // stop the ComfyUI setup started so it comes back seeing the student's own files
      if (this.state.comfyStale && (await this.stats())) await this.stopComfy();
      // ComfyUI may have stopped since the launch step (a restart between steps): start it again
      if (!(await this.stats())) {
        const launched = await this.steps.launch(this.ctx(signal));
        if (launched && launched.pid) this.state.steps.launch.result = { ...this.state.steps.launch.result, pid: launched.pid };
      }
      this.state.comfyStale = false;
      const r = await this.smokeRun({ model: this.state.model, files: this.state.files, signal });
      if (!r.ok) throw Object.assign(new Error(r.message), { detail: r.detail, code: r.cancelled ? "cancelled" : undefined });
      return { image: r.image, seconds: r.seconds };
    });
  }

  async retrySmoke() {
    await this.guard((signal) => this.runSmoke(signal));
  }

  // Skip a failed test with a warning; the app never stays blocked on it.
  skipSmoke() {
    if (this.busy()) return;
    State.setStep(this.state, "smoke", "skipped", { warning: "The test image was skipped. If generating fails, run setup again from the tray menu." });
    this.save();
    this.update();
  }

  // Advanced: use an existing ComfyUI as it is. Nothing is installed into it or changed,
  // so the install, model and test steps are all skipped.
  adoptComfy(install) {
    if (this.busy() || !install || !install.dir || !install.python) return;
    this.state.adopted = { dir: install.dir, python: install.python, kind: install.kind || "folder" };
    for (const id of [...INSTALL, "model", "smoke"]) State.setStep(this.state, id, "skipped");
    if (this.state.steps.detect.status !== "done") State.setStep(this.state, "detect", "skipped");
    this.save();
    this.update();
  }

  // Advanced: recognize weights in a folder by hash instead of downloading them.
  async adoptWeights(folder) {
    await this.guard(async () => {
      const found = await models.adoptFolder(this.ctx(null), folder, models.MANIFEST,
                                             (name) => this.emit("line", `Checking ${name}`));
      if (found.length && this.state.steps.launch.status === "done") this.state.comfyStale = true;
      this.save();
      this.emit("adopted", { found, complete: models.completeSets(this.modelsDir(), models.MANIFEST, this.state.files) });
    });
  }

  cancel() {
    if (this.abort) this.abort.abort();
  }

  reset() {
    if (this.busy()) return;
    this.state = State.reset(this.stateDir);
    this.update();
  }

  // What the shell should run once setup is complete: the interpreter and the ComfyUI
  // folder for server.py's Start button. Null while setup is not complete.
  launchTarget() {
    if (!State.complete(this.state)) return null;
    if (this.state.adopted) return { python: this.state.adopted.python, comfyDir: this.state.adopted.dir };
    return { python: this.p.python, comfyDir: this.p.root };
  }

  // True when the student has not started setup at all (every step still pending).
  untouched() {
    return State.STEPS.every((id) => this.state.steps[id].status === "pending") && !this.state.adopted;
  }

  // Copy details: OS, hardware, pins, the failing step, its error and output tail. The page
  // shows it in full before it goes to the clipboard; nothing is sent anywhere.
  details() {
    const s = this.state;
    const failed = State.STEPS.filter((id) => s.steps[id].status === "failed");
    const lines = [`SUTDio setup`, `OS: ${process.platform} ${os.release()} ${process.arch}`];
    if (s.hardware) lines.push(`Hardware: ${detect.summary(s.hardware)} (tier ${s.hardware.tier})`);
    lines.push(`Pins: ${JSON.stringify(s.pins)}`);
    for (const id of failed) {
      lines.push("", `Step: ${LABELS[id]} (${id})`, `Error: ${s.steps[id].error}`);
      if (s.steps[id].detail) lines.push("", s.steps[id].detail);
    }
    return lines.join("\n");
  }
}

module.exports = { Wizard, LABELS, INSTALL };
