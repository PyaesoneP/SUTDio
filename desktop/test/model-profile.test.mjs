// Model-profile selector checks: an explicit profile, not the checkpoint filename,
// decides the graph. A renamed adopted checkpoint therefore works, and the prompt
// carries over across model and profile changes in Text to Image.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
const helperSource = app.slice(app.indexOf("const isFlux2KleinName"), app.indexOf("const S = {"));
const applySnapSource = app.slice(app.indexOf("function applySnap(s) {"), app.indexOf("const persistForm"));
const handlersSource = app.slice(app.indexOf("  const onFormInput = e => {"), app.indexOf("  $$('[data-form]')"));

const H3 = "minimax_h3_image_pruned_int8_convrot.safetensors";
const FLUX = "flux-2-klein-4b-fp8.safetensors";
const RENAMED = "klein_renamed.safetensors";
const TURBO = "minimax_h3_turbo_v4.safetensors";
const clone = (value) => JSON.parse(JSON.stringify(value));

function makeHelpers(values = {}) {
  return new Function("val", `${helperSource}\nreturn {
    explicitProfile, profileForName, modelProfile, isProfileFamilyChange,
    samplingProfileForProfiles, isFlux2Profile,
  };`)((id) => values[id]);
}

test("profileForName maps official filenames and leaves renamed files unknown", () => {
  const h = makeHelpers();
  assert.equal(h.profileForName(FLUX), "flux2-distilled");
  assert.equal(h.profileForName("flux-2-klein-base-4b.safetensors"), "flux2-base");
  assert.equal(h.profileForName(H3), "h3");
  assert.equal(h.profileForName(RENAMED), null);
  assert.equal(h.isProfileFamilyChange("h3", "flux2-distilled"), true);
  assert.equal(h.isProfileFamilyChange("flux2-distilled", "flux2-base"), false);
  assert.equal(h.isProfileFamilyChange(null, "flux2-distilled"), false);
});

test("an explicit profile wins over the filename, including for renamed files", () => {
  const values = { model: RENAMED, profile: "flux2-distilled" };
  const h = makeHelpers(values);
  assert.equal(h.explicitProfile(), "flux2-distilled");
  assert.equal(h.modelProfile(), "flux2-distilled");
  assert.equal(h.isFlux2Profile(h.modelProfile()), true);
  values.profile = "auto";
  assert.equal(h.modelProfile(), null); // Auto falls back to the filename, which is unknown here
  values.model = FLUX;
  assert.equal(h.modelProfile(), "flux2-distilled");
});

test("profile transitions pick FLUX.2 or H3 sampling defaults", () => {
  const h = makeHelpers();
  assert.equal(h.samplingProfileForProfiles("h3", "flux2-distilled", 50, "er_sde"), "flux2");
  assert.equal(h.samplingProfileForProfiles(null, "flux2-distilled", 50, "er_sde"), "flux2");
  assert.equal(h.samplingProfileForProfiles("flux2-distilled", "h3", 4, "euler", "t2i", H3), "h3-official");
  assert.equal(h.samplingProfileForProfiles("flux2-distilled", "h3", 4, "euler", "t2i", "minimax_h3_custom.safetensors"), "h3-custom");
  assert.equal(h.samplingProfileForProfiles("flux2-distilled", "h3", 8, "euler"), null); // custom sampling kept
  assert.equal(h.samplingProfileForProfiles("h3", "flux2-distilled", 50, "er_sde", "video"), null);
});

function makeHarness(installed = [H3, FLUX, RENAMED]) {
  const values = { model: H3, profile: "auto", prompt: "A mug on a desk", steps: 50,
                   sampler: "er_sde", scheduler: "simple", mp: 3, aspect: "1:1 square" };
  const forms = { "form.t2i": { v: { ...values }, loras: [{ name: TURBO, strength: 0.38 }] } };
  const S = { mode: "t2i", lastModel: H3, lastProfile: "h3", loras: [{ name: TURBO, strength: 0.38 }], sel: new Set() };
  const toasts = [];
  const elements = {
    model: { tagName: "SELECT", options: [H3, FLUX, RENAMED].map((value) => ({ value })) },
    profile: { tagName: "SELECT", options: ["auto", "h3", "flux2-distilled", "flux2-base"].map((value) => ({ value })) },
    steps: { tagName: "INPUT" },
    sampler: { tagName: "SELECT", options: ["er_sde", "euler"].map((value) => ({ value })) },
    scheduler: { tagName: "SELECT", options: [{ value: "simple" }] },
    mp: { tagName: "INPUT" },
    aspect: { tagName: "SELECT", options: [{ value: "1:1" }, { value: "1:1 square" }] },
    prompt: { tagName: "TEXTAREA" },
  };
  const sandbox = {
    S, values, forms, toasts,
    DEFAULTS: { img: { steps: 50, sampler: "er_sde", scheduler: "simple", prefix: "test" },
                video: { steps: 20, sampler: "res_multistep", scheduler: "simple", prefix: "test" } },
    IMG_CKPT: H3,
    opts: () => installed,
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
    refresh: () => {},
    document: { body: { classList: { remove: () => {} } }, getElementById: (id) => elements[id] },
    $$: () => [],
    $: () => null,
  };
  const factory = new Function("sandbox", `with (sandbox) {
    ${helperSource}
    ${applySnapSource}
    ${handlersSource}
    return { onFormChange, applySnap, modelContradictsProfile };
  }`);
  return { api: factory(sandbox), S, values, forms, toasts };
}

const changeEvent = (id) => ({ target: { id, matches: (selector) => selector === "select[data-persist]" } });

test("choosing a FLUX.2 profile for a renamed checkpoint applies distilled defaults and keeps the prompt", () => {
  const { api, S, values, forms } = makeHarness();
  values.model = RENAMED;
  api.onFormChange(changeEvent("model")); // Auto with an unknown filename: nothing changes yet
  assert.equal(values.steps, 50);

  values.profile = "flux2-distilled";
  api.onFormChange(changeEvent("profile"));
  assert.equal(S.mpChosen, false); // entry default is not a user choice
  assert.equal(values.steps, 4);
  assert.equal(values.sampler, "euler");
  assert.equal(values.mp, 1);          // recommended 1024x1024, not the H3 3 MP size
  assert.equal(values.aspect, "1:1");
  assert.equal(values.prompt, "A mug on a desk"); // prompt carries over
  assert.equal(forms["form.t2i"].v.prompt, "A mug on a desk");
  assert.deepEqual(S.loras, []);
  assert.equal(S.lastProfile, "flux2-distilled");
});

test("switching H3 to FLUX.2 by filename also carries the prompt and sets 1 MP", () => {
  const { api, values, forms } = makeHarness();
  values.model = FLUX;
  api.onFormChange(changeEvent("model"));
  assert.equal(values.steps, 4);
  assert.equal(values.mp, 1);
  assert.equal(values.prompt, "A mug on a desk");
  assert.equal(forms["form.t2i"].v.prompt, "A mug on a desk");
});

test("picking a model loads its installed checkpoint, in both directions", () => {
  const { api, values } = makeHarness();
  values.profile = "flux2-distilled";
  api.onFormChange(changeEvent("profile"));
  assert.equal(values.model, FLUX);
  assert.equal(values.steps, 4);
  values.profile = "h3";
  api.onFormChange(changeEvent("profile"));
  assert.equal(values.model, H3);
  assert.equal(values.steps, 6);
  assert.equal(values.mp, 3);
});

test("picking a model that is not installed warns and leaves a mismatch Generate can refuse", () => {
  const { api, values, toasts } = makeHarness([H3]);
  values.profile = "flux2-base";
  api.onFormChange(changeEvent("profile"));
  assert.equal(values.model, H3);
  assert.match(toasts[0][1], /FLUX\.2 Klein 4B base not found/);
  assert.equal(api.modelContradictsProfile(), true);
});

test("picking a checkpoint that names another model hands the menu back to Auto", () => {
  const { api, values } = makeHarness();
  values.profile = "h3";
  values.model = FLUX;
  api.onFormChange(changeEvent("model"));
  assert.equal(values.profile, "auto");
  assert.equal(values.steps, 4);
});

test("leaving FLUX.2 restores the H3 megapixel size remembered on entry", () => {
  const { api, values } = makeHarness();
  values.mp = 2;
  values.model = FLUX;
  api.onFormChange(changeEvent("model"));
  assert.equal(values.mp, 1);
  values.model = H3;
  api.onFormChange(changeEvent("model"));
  assert.equal(values.steps, 6);
  assert.equal(values.mp, 2);
});

test("a FLUX.2 profile does not leak into video mode", () => {
  const values = { model: RENAMED, profile: "flux2-distilled" };
  const helpers = new Function("val", "S", `${helperSource}\nreturn { flux2Klein4B };`)((id) => values[id], { mode: "video" });
  assert.equal(helpers.flux2Klein4B(), false);
  const imageHelpers = new Function("val", "S", `${helperSource}\nreturn { flux2Klein4B };`)((id) => values[id], { mode: "t2i" });
  assert.equal(imageHelpers.flux2Klein4B(), true);
});

const fillSource = app.slice(app.indexOf("function fill("), app.indexOf("async function loadInfo"));
const fillModeSource = app.slice(app.indexOf("function fillModeOptions"), app.indexOf("/* ───────── form snapshots"));

function makeFillHarness(values, mode = "t2i",
  encoders = ["qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "qwen_3_4b.safetensors"]) {
  const elements = {};
  for (const id of ["sampler", "scheduler", "model", "te", "vae", "avae", "aspect", "steps", "mp"])
    elements[id] = { value: values[id] ?? "", innerHTML: "", tagName: "SELECT" };
  const lists = {
    "UNETLoader:unet_name": [H3, FLUX, RENAMED],
    "UnetLoaderGGUF:unet_name": ["some_h3_checkpoint.gguf"],
    "CLIPLoader:clip_name": encoders,
    "VAELoader:vae_name": ["minimax_h3_image_vae_fp16.safetensors", "flux2-vae.safetensors"],
    "KSamplerSelect:sampler_name": ["er_sde", "euler"],
    "BasicScheduler:scheduler": ["simple"],
    "H3StudioGenerate:aspect_ratio": ["1:1 square"],
  };
  const sandbox = {
    S: { mode, loras: [], lastProfile: "h3", mpChosen: !!values.mpChosen },
    DEFAULTS: { img: { steps: 50, sampler: "er_sde", scheduler: "simple", prefix: "test" },
                video: { steps: 20, sampler: "res_multistep", scheduler: "simple", prefix: "test" } },
    val: (id) => values[id],
    setVal: (id, value) => { values[id] = value; elements[id].value = value; },
    IMG_CKPT: "minimax_h3_image_pruned_int8_convrot.safetensors",
    esc: (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])),
    group: (mode) => mode === "video" ? "video" : "img",
    opts: (node, input) => lists[`${node}:${input}`] ?? [],
    renderLoras: () => {},
    $$: () => [],
    document: { getElementById: (id) => elements[id] },
  };
  const factory = new Function("sandbox", `with (sandbox) {
    ${helperSource}
    ${fillSource}
    ${fillModeSource}
    return { fillModeOptions };
  }`);
  return { api: factory(sandbox), values, elements };
}

test("a FLUX.2 size the user chose is not reset to 1 MP on first load", () => {
  const base = { model: FLUX, profile: "auto", te: "qwen_3_4b.safetensors", vae: "flux2-vae.safetensors",
                 steps: 4, sampler: "euler", scheduler: "simple", mp: 3, aspect: "1:1" };
  const chosen = makeFillHarness({ ...base, mpChosen: true });
  chosen.api.fillModeOptions({ applyDefaults: true });
  assert.equal(chosen.values.mp, 3);

  const stale = makeFillHarness({ ...base, mpChosen: false });
  stale.api.fillModeOptions({ applyDefaults: true });
  assert.equal(stale.values.mp, 1);
});

test("applySnap restores mpChosen and prevH3Mp from a saved form", () => {
  const { api, S } = makeHarness();
  S.mode = "t2i";
  api.applySnap({ v: { model: FLUX, steps: 4 }, loras: [], mpChosen: true, prevH3Mp: 2 });
  assert.equal(S.mpChosen, true);
  assert.equal(S.prevH3Mp, 2);
});

test("explicit FLUX.2 profile clears stale H3 encoder and VAE and excludes GGUF", () => {
  const values = { model: RENAMED, profile: "flux2-distilled", te: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
                   vae: "minimax_h3_image_vae_fp16.safetensors", steps: 50, sampler: "er_sde",
                   scheduler: "simple", mp: 3, aspect: "1:1 square" };
  const { api, elements } = makeFillHarness(values);
  api.fillModeOptions({ applyDefaults: true });
  assert.equal(elements.te.value, "qwen_3_4b.safetensors");
  assert.equal(elements.vae.value, "flux2-vae.safetensors");
  assert.equal(values.steps, 4);
  assert.equal(values.mp, 1);
  assert.ok(elements.model.innerHTML.includes(RENAMED));
  assert.ok(!elements.model.innerHTML.includes(".gguf"));
});

test("going back to H3 picks an H3 encoder even when others sort first", () => {
  const values = { model: H3, profile: "h3", te: "qwen_3_4b.safetensors", vae: "flux2-vae.safetensors",
                   steps: 6, sampler: "euler", scheduler: "simple", mp: 3, aspect: "" };
  const { api, elements } = makeFillHarness(values, "t2i", ["qwen3.5_9b_w4a8_gptq.safetensors",
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "qwen_3_4b.safetensors"]);
  api.fillModeOptions();
  assert.equal(elements.te.value, "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors");
});

test("edit tabs offer the source picture's shape first under FLUX.2", () => {
  const values = { model: FLUX, profile: "auto", te: "qwen_3_4b.safetensors", vae: "flux2-vae.safetensors",
                   steps: 4, sampler: "euler", scheduler: "simple", mp: 1, aspect: "" };
  const edit = makeFillHarness(values, "i2i");
  edit.api.fillModeOptions();
  assert.equal(edit.elements.aspect.value, "source image");
  assert.match(edit.elements.aspect.innerHTML, /source image.*16:9/);

  const text = makeFillHarness(values, "t2i");
  text.api.fillModeOptions();
  assert.equal(text.elements.aspect.value, "1:1");
  assert.doesNotMatch(text.elements.aspect.innerHTML, /source image/);
});

test("picture labels and limits follow the model", () => {
  const make = (model, mode = "multi") => new Function("val", "S", "$", `${helperSource}\nreturn { pictureRef, pictureLimit };`)(
    (id) => ({ model, profile: "auto" })[id], { mode }, (selector) => ({ dataset: { max: selector.includes("multi") ? "9" : "1" } }));
  const flux = make(FLUX), h3 = make(H3);
  assert.equal(flux.pictureRef(2), "image 2");
  assert.equal(flux.pictureLimit("multi"), 4);
  assert.equal(flux.pictureLimit("i2i"), 1);
  assert.equal(h3.pictureRef(2), "<Picture 2>");
  assert.equal(h3.pictureLimit("multi"), 9);
  assert.equal(make(FLUX, "video").pictureRef(1), "<Picture 1>"); // video is always H3
});
