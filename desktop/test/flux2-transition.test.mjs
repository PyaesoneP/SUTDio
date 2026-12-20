// Event-sequence checks run the real model transition handlers with mocked form storage.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
const H3 = "minimax_h3_custom.safetensors";
const FLUX = "flux-2-klein-4b-fp8.safetensors";
const TURBO = "minimax_h3_turbo_v4.safetensors";
const clone = (value) => JSON.parse(JSON.stringify(value));
const helperSource = app.slice(app.indexOf("const isFlux2KleinName"), app.indexOf("const S = {"));
const applySnapSource = app.slice(app.indexOf("function applySnap(s) {"), app.indexOf("const persistForm"));
const setModeSource = app.slice(app.indexOf("function setMode(m,"), app.indexOf("/* ───────── visibility, labels, derived values"));
const handlersSource = app.slice(app.indexOf("  const onFormInput = e => {"), app.indexOf("  $$('[data-form]')"));

function makeHarness(mode) {
  const values = { model: H3, steps: 50, sampler: "er_sde", scheduler: "simple" };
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
    trimH3LorasForFlux2: () => false,
    updateBulk: () => {},
    placeAllSegs: () => {},
    toast: (...args) => { toasts.push(args); },
    document: { body: { classList: { remove: () => {} } }, getElementById: (id) => elements[id] },
    $$: () => [],
    $: () => null,
  };
  const factory = new Function("sandbox", `with (sandbox) {
    ${helperSource}
    ${applySnapSource}
    ${setModeSource}
    ${handlersSource}
    sandbox.refresh = () => {
      if (S.mode !== 'video' && flux2Klein4B() && ['i2i', 'multi'].includes(S.mode)) {
        setMode('t2i', { keepForm: true });
      }
    };
    return { setMode, applySnap, onFormInput, onFormChange };
  }`);
  const api = factory(sandbox);
  return { api, S, values, forms, toasts };
}

function modelEvent() {
  return { target: { id: "model", matches: (selector) => selector === "select[data-persist]" } };
}

for (const mode of ["i2i", "multi"]) {
  test(`${mode} transition bounces before saving and applies FLUX.2 defaults`, () => {
    const { api, S, values, forms, toasts } = makeHarness(mode);
    const event = modelEvent();
    values.model = FLUX;
    api.onFormInput(event);
    assert.equal(S.mode, mode);
    assert.equal(forms[`form.${mode}`].v.model, H3);

    api.onFormChange(event);
    assert.equal(S.mode, "t2i");
    assert.ok(toasts.some((args) => args[1] === "Text to Image only"));
    assert.equal(values.steps, 4);
    assert.equal(values.sampler, "euler");
    assert.equal(forms["form.t2i"].v.model, FLUX);
    assert.equal(forms["form.t2i"].v.steps, 4);
    assert.equal(forms["form.t2i"].v.sampler, "euler");
    assert.equal(forms[`form.${mode}`].v.model, H3);
    assert.equal(forms[`form.${mode}`].v.steps, 50);
    assert.equal(S.lastModel, FLUX);
    assert.deepEqual(S.loras, []);

    values.model = H3;
    values.steps = 50;
    values.sampler = "er_sde";
    api.applySnap(forms["form.t2i"]);
    assert.equal(values.model, FLUX);
    assert.equal(values.steps, 4);
    assert.equal(values.sampler, "euler");
    S.lastModel = FLUX;

    values.model = H3;
    api.onFormInput(event);
    api.onFormChange(event);
    assert.equal(values.steps, 50);
    assert.equal(values.sampler, "er_sde");
    api.setMode(mode);
    assert.equal(S.mode, mode);
    assert.equal(values.model, H3);
  });
}

for (const mode of ["i2i", "multi"]) {
  test(`${mode} model menu bounces with FLUX.2 defaults and leaves the edit form alone`, () => {
    const { api, S, values, forms } = makeHarness(mode);
    const event = { target: { id: "profile", matches: (selector) =>
      selector === "select[data-persist]" || selector === "[data-persist]", closest: () => null } };
    values.profile = "flux2-distilled";
    api.onFormInput(event); // browsers fire input first
    assert.equal(S.mode, mode);
    api.onFormChange(event);
    assert.equal(S.mode, "t2i");
    assert.equal(values.model, FLUX);
    assert.equal(values.steps, 4);
    assert.equal(values.sampler, "euler");
    assert.equal(forms["form.t2i"].v.model, FLUX);
    assert.equal(forms[`form.${mode}`].v.model, H3);
    assert.equal(forms[`form.${mode}`].v.profile, undefined);
  });
}

test("restoring an old FLUX.2 edit form removes unsupported model and sampling state", () => {
  const { api, S, values, forms } = makeHarness("i2i");
  forms["form.i2i"] = {
    v: { model: FLUX, steps: 4, sampler: "euler", scheduler: "simple" },
    loras: [{ name: "flux-lora.safetensors", strength: 1 }],
  };
  values.model = H3;
  values.steps = 50;
  values.sampler = "er_sde";
  S.mode = "t2i";
  S.lastModel = H3;

  api.setMode("i2i");
  assert.equal(S.mode, "i2i");
  assert.equal(values.model, H3);
  assert.equal(values.steps, 50);
  assert.equal(values.sampler, "er_sde");
  assert.equal(forms["form.i2i"].v.model, undefined);
  assert.equal(forms["form.i2i"].v.steps, undefined);
  assert.deepEqual(S.loras, []);
});
