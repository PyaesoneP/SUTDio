// Wizard state: resume skips finished steps, a crash mid-write keeps the last good file,
// a step left running reruns, and a corrupt file never stops the wizard.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const W = require("../wizard/state.js");

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-wiz-"));

test("a missing file gives a fresh state that starts at detect", () => {
  const s = W.load(tmpdir());
  assert.equal(W.nextStep(s), "detect");
  assert.equal(W.complete(s), false);
});

test("resume skips the steps already done", () => {
  const dir = tmpdir();
  const s = W.load(dir);
  W.setStep(s, "detect", "done");
  W.setStep(s, "uv", "done");
  s.pins.uv = "0.9.0";
  W.save(dir, s);
  const again = W.load(dir);
  assert.equal(W.nextStep(again), "python");
  assert.equal(again.pins.uv, "0.9.0");
});

test("a step left running reruns on resume", () => {
  const dir = tmpdir();
  const s = W.load(dir);
  W.setStep(s, "detect", "done");
  W.setStep(s, "uv", "running");
  W.save(dir, s);
  assert.equal(W.nextStep(W.load(dir)), "uv");
});

test("a failure records the last error and clears on success", () => {
  const s = W.fresh();
  W.setStep(s, "detect", "failed", { error: "nvidia-smi timed out" });
  assert.deepEqual(s.lastError, { step: "detect", message: "nvidia-smi timed out" });
  assert.equal(s.steps.detect.error, "nvidia-smi timed out");
  W.setStep(s, "detect", "done");
  assert.equal(s.steps.detect.error, undefined);
});

test("a leftover temp file from a crash mid-write does not replace the good state", () => {
  const dir = tmpdir();
  const s = W.load(dir);
  W.setStep(s, "detect", "done");
  W.save(dir, s);
  fs.writeFileSync(path.join(dir, W.FILE + ".999.tmp"), "{ half a fi");
  assert.equal(W.nextStep(W.load(dir)), "uv");
});

test("a corrupt file is kept aside and the wizard starts over", () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, W.FILE), "{ not json");
  const s = W.load(dir);
  assert.equal(W.nextStep(s), "detect");
  assert.ok(fs.existsSync(path.join(dir, W.FILE + ".bad")));
});

test("a file from another version starts over", () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, W.FILE), JSON.stringify({ version: 99, steps: { detect: { status: "done" } } }));
  assert.equal(W.nextStep(W.load(dir)), "detect");
});

test("reset deletes the one file", () => {
  const dir = tmpdir();
  W.save(dir, W.setStep(W.fresh(), "detect", "done"));
  const s = W.reset(dir);
  assert.equal(fs.existsSync(path.join(dir, W.FILE)), false);
  assert.equal(W.nextStep(s), "detect");
});

test("every step done or skipped means complete", () => {
  const s = W.fresh();
  for (const id of W.STEPS) W.setStep(s, id, id === "smoke" ? "skipped" : "done");
  assert.equal(W.complete(s), true);
  assert.equal(W.nextStep(s), null);
});

test("unknown steps and statuses are refused", () => {
  assert.throws(() => W.setStep(W.fresh(), "nope", "done"));
  assert.throws(() => W.setStep(W.fresh(), "detect", "finished"));
});
