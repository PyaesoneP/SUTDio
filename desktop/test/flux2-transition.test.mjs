// Event-sequence checks run the real model transition handlers with mocked form storage.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
// the real checks restored state goes through, without the storage itself (load and save are stubbed)
const storageHelpers = app.slice(app.indexOf("const shapeOf"), app.indexOf("const load = "));
const H3 = "minimax_h3_custom.safetensors";
const FLUX = "flux-2-klein-4b-fp8.safetensors";
const TURBO = "minimax_h3_turbo_v4.safetensors";
const clone = (value) => JSON.parse(JSON.stringify(value));
const helperSource = app.slice(app.indexOf("const isFlux2KleinName"), app.indexOf("const S = {"));
const applySnapSource = app.slice(app.indexOf("function applySnap(s) {"), app.indexOf("const persistForm"));
const setModeSource = app.slice(app.indexOf("function setMode(m)"), app.indexOf("/* ───────── visibility, labels, derived values"));
const handlersSource = app.slice(app.indexOf("  const onFormInput = e => {"), app.indexOf("  $$('[data-form]')"));

function makeHarness(mode) {
  const values = { model: H3, steps: 50, sampler: "er_sde", scheduler: "simple", mp: 3, aspect: "source image" };
  const forms = {
    [`form.${mode}`]: { v: { ...values }, loras: [{ name: TURBO, strength: 0.38 }] },
    "form.t2i": { v: { ...values }, loras: [] },
  };
  const S = { mode, lastModel: H3, loras: [{ name: TURBO, strength: 0.38 }], sel: new Set() };
  const toasts = [];
  const elements = {
    model: { tagName: "SELECT", options: [H3, FLUX].map((value) => ({ value })) },
    steps: { tagName: "INPUT" },
    sampler: { tagName: "SELECT", options: ["er_sde", "euler"].map((value) => ({ value })) },
    scheduler: { tagName: "SELECT", options: [{ value: "simple" }] },
    mp: { tagName: "INPUT" },
    aspect: { tagName: "SELECT", options: ["source image", "1:1", "16:9"].map((value) => ({ value })) },
  };
  const sandbox = {
    S,
    DEFAULTS: { img: { steps: 50, sampler: "er_sde", scheduler: "simple", prefix: "test" },
                video: { steps: 20, sampler: "res_multistep", scheduler: "simple", prefix: "test" } },
    IMG_CKPT: "minimax_h3_image_pruned_int8_convrot.safetensors",
    opts: () => [H3, FLUX],
    val: (id) => values[id],
    setVal: (id, value) => { values[id] = value; },
    group: (mode) => mode === "video" ? "video" : "img",
    load: (key) => forms[key] ?? null,
    save: (key, value) => { forms[key] = clone(value); },
    persistForm: () => { forms[`form.${S.mode}`] = clone({ v: { ...values }, loras: S.loras }); },
    fillModeOptions: () => {},
    renderLoras: () => {},
    trimForeignLoras: () => false,
    updateBulk: () => {},
    placeAllSegs: () => {}, renderLayout: () => {},
    toast: (...args) => { toasts.push(args); },
    document: { body: { classList: { remove: () => {} } }, getElementById: (id) => elements[id] },
    $$: () => [],
    $: () => null,
  };
  const factory = new Function("sandbox", `with (sandbox) {
    ${storageHelpers}
    ${helperSource}
    ${applySnapSource}
    const showModels = () => {};
    ${setModeSource}
    ${handlersSource}
    sandbox.refresh = () => {};
    return { setMode, applySnap, onFormInput, onFormChange };
  }`);
  const api = factory(sandbox);
  return { api, S, values, forms, toasts };
}

function modelEvent() {
  return { target: { id: "model", matches: (selector) => selector === "select[data-persist]" } };
}

const profileEvent = { target: { id: "profile", matches: (selector) =>
  selector === "select[data-persist]" || selector === "[data-persist]", closest: () => null } };

for (const mode of ["i2i", "multi"]) {
  for (const [how, event, field, value] of [
    ["checkpoint list", modelEvent(), "model", FLUX],
    ["model menu", profileEvent, "profile", "flux2-distilled"],
  ]) {
    test(`${mode}: picking FLUX.2 in the ${how} stays in the tab and can be undone`, () => {
      const { api, S, values, forms, toasts } = makeHarness(mode);
      values[field] = value;
      api.onFormInput(event); // browsers fire input first; nothing may be saved yet
      assert.equal(forms[`form.${mode}`].v.model, H3);
      api.onFormChange(event);
      assert.equal(S.mode, mode);
      assert.deepEqual(toasts, []);
      assert.equal(values.model, FLUX);
      assert.equal(values.steps, 4);
      assert.equal(values.sampler, "euler");
      assert.equal(values.mp, 1);
      assert.equal(values.aspect, "source image");
      assert.deepEqual(S.loras, []);
      assert.equal(forms[`form.${mode}`].v.model, FLUX);
      assert.equal(forms["form.t2i"].v.model, H3);

      values[field] = field === "model" ? H3 : "h3";
      api.onFormInput(event);
      api.onFormChange(event);
      assert.equal(values.model, H3);
      assert.equal(values.steps, 50);
      assert.equal(values.sampler, "er_sde");
      assert.equal(values.mp, 3);
    });
  }
}

test("a saved FLUX.2 edit form survives a round trip through another tab", () => {
  const { api, S, values } = makeHarness("i2i");
  values.model = FLUX;
  api.onFormChange(modelEvent());
  values.aspect = "16:9";
  api.setMode("t2i");
  assert.equal(values.model, H3);
  api.setMode("i2i");
  assert.equal(S.mode, "i2i");
  assert.equal(values.model, FLUX);
  assert.equal(values.steps, 4);
  assert.equal(values.sampler, "euler");
  assert.equal(values.aspect, "16:9");
});

test("the first visit to an edit tab from FLUX.2 follows the source picture and keeps the chosen size", () => {
  const { api, S, values, forms } = makeHarness("t2i");
  delete forms["form.i2i"];
  Object.assign(values, { model: FLUX, steps: 4, sampler: "euler", mp: 2, aspect: "1:1" });
  Object.assign(S, { lastModel: FLUX, lastProfile: "flux2-distilled", mpChosen: true, prevH3Mp: 3 });
  api.setMode("i2i");
  assert.equal(values.model, FLUX);
  assert.equal(values.steps, 4);
  assert.equal(values.aspect, "source image");
  assert.equal(values.mp, 2);
  assert.equal(S.prevH3Mp, 3);
});

test("moving from a FLUX.2 tab to a saved H3 tab keeps that tab's own size", () => {
  const { api, S, values, forms } = makeHarness("t2i");
  forms["form.i2i"] = { v: { model: H3, steps: 30, sampler: "er_sde", scheduler: "simple", mp: 2 }, loras: [] };
  Object.assign(values, { model: FLUX, steps: 4, sampler: "euler", mp: 1 });
  Object.assign(S, { lastModel: FLUX, lastProfile: "flux2-distilled" });
  api.setMode("i2i");
  assert.equal(values.model, H3);
  assert.equal(values.mp, 2);
});
