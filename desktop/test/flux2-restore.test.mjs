// Restore checks run the real restore and snapshot functions with model-dependent loader options.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
// the real checks restored state goes through, without the storage itself (load and save are stubbed)
const storageHelpers = app.slice(app.indexOf("const shapeOf"), app.indexOf("const load = "));
const H3_IMAGE = "minimax_h3_image_pruned_int8_convrot.safetensors";
const H3_VIDEO = "minimax_h3_fl2va_pruned_int8_convrot.safetensors";
const FLUX = "flux-2-klein-4b-fp8.safetensors";
const H3_TE = "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors";
const H3_VAE = "minimax_h3_image_vae_fp16.safetensors";
const H3_VIDEO_VAE = "minimax_h3_video_vae_fp16.safetensors";
const FLUX_TE = "qwen_3_4b.safetensors";
const FLUX_VAE = "FLUX2/flux2-vae.safetensors";
const clone = (value) => JSON.parse(JSON.stringify(value));
const helperSource = app.slice(app.indexOf("const isFlux2KleinName"), app.indexOf("const S = {"));
const applySnapSource = app.slice(app.indexOf("function applySnap(s) {"), app.indexOf("const persistForm"));
const restoreSource = app.slice(app.indexOf("function restore(run) {"), app.indexOf("function modal(html)"));

function makeHarness(currentModel) {
  const currentFlux = currentModel === FLUX;
  const currentH3Image = /h3_image/i.test(currentModel);
  const values = {
    model: currentModel,
    te: currentFlux ? FLUX_TE : H3_TE,
    vae: currentFlux ? FLUX_VAE : currentH3Image ? H3_VAE : H3_VIDEO_VAE,
    steps: 50,
    sampler: "er_sde",
    scheduler: "simple",
  };
  const elements = {
    model: { tagName: "SELECT", options: [H3_IMAGE, H3_VIDEO, FLUX].map((value) => ({ value })) },
    te: { tagName: "SELECT", options: [] },
    vae: { tagName: "SELECT", options: [] },
    steps: { tagName: "INPUT" },
    sampler: { tagName: "SELECT", options: ["er_sde", "euler"].map((value) => ({ value })) },
    scheduler: { tagName: "SELECT", options: [{ value: "simple" }] },
  };
  const forms = {};
  const S = { mode: "t2i", lastModel: currentModel, loras: [], sel: new Set(), lists: {}, guides: [] };
  const sandbox = {
    S,
    val: (id) => values[id],
    setVal: (id, value) => { values[id] = value; },
    load: (key) => forms[key] ?? null,
    save: (key, value) => { forms[key] = clone(value); },
    persistForm: () => { forms[`form.${S.mode}`] = clone({ v: { ...values }, loras: S.loras }); },
    fillModeOptions: () => {
      const flux = values.model === FLUX;
      const h3Image = /h3_image/i.test(values.model);
      const te = flux ? FLUX_TE : H3_TE;
      const vae = flux ? FLUX_VAE : h3Image ? H3_VAE : H3_VIDEO_VAE;
      elements.te.options = [{ value: te }];
      elements.vae.options = [{ value: vae }];
      if (values.te !== te) values.te = te;
      if (values.vae !== vae) values.vae = vae;
    },
    renderLoras: () => {},
    renderLayout: () => {},
    changed: () => {},
    updateBulk: () => {},
    placeAllSegs: () => {},
    toast: () => {},
    document: { getElementById: (id) => elements[id] },
    $$: () => [],
    $: () => null,
  };
  const factory = new Function("sandbox", `with (sandbox) {
    ${storageHelpers}
    ${helperSource}
    ${applySnapSource}
    ${restoreSource}
    return { restore, applySnap };
  }`);
  const api = factory(sandbox);
  return { api, S, values, elements, forms };
}

function makeRun(model, mode) {
  const flux = model === FLUX;
  return {
    seed: 42,
    restore: {
      mode,
      form: {
        v: {
          model,
          te: flux ? FLUX_TE : H3_TE,
          vae: flux ? FLUX_VAE : H3_VAE,
          steps: flux ? 4 : 6,
          sampler: "euler",
          scheduler: "simple",
        },
        loras: [],
      },
      lists: {},
      guides: [],
    },
  };
}

test("restoring an H3 text-to-image run replaces FLUX.2 loader options and values", () => {
  const { api, values, elements } = makeHarness(FLUX);
  api.restore(makeRun(H3_IMAGE, "t2i"));
  assert.equal(values.model, H3_IMAGE);
  assert.equal(values.te, H3_TE);
  assert.equal(values.vae, H3_VAE);
  assert.deepEqual(elements.te.options.map((option) => option.value), [H3_TE]);
  assert.deepEqual(elements.vae.options.map((option) => option.value), [H3_VAE]);
});

test("restoring an H3 image run replaces a video VAE selection", () => {
  const { api, S, values, elements } = makeHarness(H3_VIDEO);
  api.restore(makeRun(H3_IMAGE, "i2i"));
  assert.equal(S.mode, "i2i");
  assert.equal(values.model, H3_IMAGE);
  assert.equal(values.te, H3_TE);
  assert.equal(values.vae, H3_VAE);
  assert.deepEqual(elements.vae.options.map((option) => option.value), [H3_VAE]);
});

test("restoring a FLUX.2 run restores its loader options after an H3 selection", () => {
  const { api, values, elements } = makeHarness(H3_IMAGE);
  api.restore(makeRun(FLUX, "t2i"));
  assert.equal(values.model, FLUX);
  assert.equal(values.te, FLUX_TE);
  assert.equal(values.vae, FLUX_VAE);
  assert.deepEqual(elements.te.options.map((option) => option.value), [FLUX_TE]);
  assert.deepEqual(elements.vae.options.map((option) => option.value), [FLUX_VAE]);
});
