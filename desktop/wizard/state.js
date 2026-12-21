// Setup wizard state: one JSON file in the app data folder (docs/wizard-spec.md, issue #22).
// It records each step's status, the versions pinned on first run, the model files already
// in place, partial download sizes, the chosen model and the last error. Writes go to a
// temp file that is then renamed over the real one, so a crash mid-write leaves the
// previous state intact. Reset means deleting the file. Nothing here leaves the machine.
"use strict";

const fs = require("fs");
const path = require("path");

const FILE = "wizard.json";
const VERSION = 1;

// The order the wizard runs them in. Each step is skipped on resume once it is "done".
const STEPS = [
  "detect",       // hardware preflight (#55)
  "uv",           // fetch the pinned uv binary (#19)
  "python",       // uv python install (#19)
  "venv",         // private venv (#19)
  "torch",        // PyTorch CUDA or CPU wheels (#19)
  "comfyui",      // pinned ComfyUI checkout (#18)
  "requirements", // ComfyUI and server requirements (#18)
  "nodes",        // pinned custom nodes (#18)
  "launch",       // headless ComfyUI answers /system_stats (#18)
  "model",        // chosen weights downloaded and verified (#20)
  "smoke",        // one tiny generation (#21)
];

const STATUSES = new Set(["pending", "running", "done", "failed", "skipped"]);

function fresh() {
  return {
    version: VERSION,
    steps: Object.fromEntries(STEPS.map((id) => [id, { status: "pending" }])),
    pins: {},       // versions chosen on first run, so a resume never mixes releases
    hardware: null, // detection result and tier key
    model: null,    // chosen model id from models.json
    tierOverride: null, // a tier the student picked by hand over the detected one
    adopted: null,  // { dir, python, kind } when an existing ComfyUI is used as it is
    files: {},      // manifest file name -> { status: "done" | "partial", bytes, mtimeMs (when hashed), path? }
    lastError: null,
    updated: null,
  };
}

function filePath(dir) {
  return path.join(dir, FILE);
}

// A step left "running" means the app stopped mid-step: it runs again on resume.
function normalize(raw) {
  const s = fresh();
  if (!raw || typeof raw !== "object" || raw.version !== VERSION) return s;
  for (const id of STEPS) {
    const step = raw.steps && raw.steps[id];
    if (step && STATUSES.has(step.status)) {
      s.steps[id] = { ...step, status: step.status === "running" ? "pending" : step.status };
    }
  }
  for (const key of ["pins", "files"]) {
    if (raw[key] && typeof raw[key] === "object") s[key] = raw[key];
  }
  for (const key of ["hardware", "model", "tierOverride", "adopted", "comfyStale", "lastError", "updated"]) {
    if (raw[key] !== undefined) s[key] = raw[key];
  }
  return s;
}

// Load the state, or a fresh one. A file that does not parse is kept aside as
// wizard.json.bad (for Copy details) and the wizard starts over rather than refusing to run.
function load(dir) {
  let text;
  try {
    text = fs.readFileSync(filePath(dir), "utf8");
  } catch {
    return fresh();
  }
  try {
    return normalize(JSON.parse(text));
  } catch {
    try { fs.renameSync(filePath(dir), filePath(dir) + ".bad"); } catch { /* best effort */ }
    return fresh();
  }
}

function save(dir, state) {
  fs.mkdirSync(dir, { recursive: true });
  const target = filePath(dir);
  const tmp = `${target}.${process.pid}.tmp`;
  const out = { ...state, updated: new Date().toISOString() };
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, JSON.stringify(out, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, target); // replaces the old file atomically, Windows included
  return out;
}

function reset(dir) {
  fs.rmSync(filePath(dir), { force: true });
  return fresh();
}

function setStep(state, id, status, extra = {}) {
  if (!STEPS.includes(id)) throw new Error(`unknown wizard step: ${id}`);
  if (!STATUSES.has(status)) throw new Error(`unknown step status: ${status}`);
  const step = { ...state.steps[id], ...extra, status };
  if (status === "done" || status === "skipped") delete step.error;
  state.steps[id] = step;
  if (status === "failed") state.lastError = { step: id, message: extra.error || "" };
  return state;
}

// The first step that still needs to run, or null when setup is complete.
function nextStep(state) {
  return STEPS.find((id) => !["done", "skipped"].includes(state.steps[id].status)) || null;
}

function complete(state) {
  return nextStep(state) === null;
}

module.exports = { STEPS, FILE, fresh, load, save, reset, setStep, nextStep, complete };
