// UI state checks use the real helper functions with mocked form and LoRA state.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
const css = fs.readFileSync(path.join(HERE, "..", "..", "static", "style.css"), "utf8");
const helperSource = app.slice(app.indexOf("const isFlux2KleinName"), app.indexOf("const S = {"));
const helpers = new Function(`${helperSource}\nreturn {
  isSupportedImageModelName, isFlux2VaeName, isH3LoraName, isH3TextEncoderName, isFlux2TextEncoderName,
};`)();
const trimSource = app.slice(app.indexOf("function trimH3LorasForFlux2"), app.indexOf("function renderLoras"));

function trim(loras, flux2 = true) {
  const S = { loras: loras.map((l) => ({ ...l })) };
  let renders = 0;
  const run = new Function("S", "flux2Klein4B", "renderLoras", "isH3LoraName",
    `${trimSource}\nreturn trimH3LorasForFlux2();`);
  const changed = run(S, () => flux2, () => { renders++; }, helpers.isH3LoraName);
  return { S, changed, renders };
}

test("prompt builder has a CSS rule that overrides inline flex when hidden", () => {
  assert.match(css, /#bldBtn\[hidden\]\s*{\s*display:\s*none;/);
});

test("model and VAE filters accept official paths and reject lookalikes", () => {
  assert.equal(helpers.isSupportedImageModelName("flux-2-klein-4b-fp8.safetensors"), true);
  assert.equal(helpers.isSupportedImageModelName("flux-2-klein-4b-bf16.safetensors"), false);
  assert.equal(helpers.isSupportedImageModelName("minimax_h3_image_pruned_int8_convrot.safetensors"), true);
  assert.equal(helpers.isFlux2VaeName("flux2-vae.safetensors"), true);
  assert.equal(helpers.isFlux2VaeName("FLUX2/flux2-vae.safetensors"), true);
  assert.equal(helpers.isFlux2VaeName("other/vae.safetensors"), false);
});

test("loader family detectors distinguish H3 from FLUX.2 encoders and VAEs", () => {
  assert.equal(helpers.isH3TextEncoderName("qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"), true);
  assert.equal(helpers.isH3TextEncoderName("qwen_3_4b.safetensors"), false);
  assert.equal(helpers.isFlux2TextEncoderName("qwen_3_4b.safetensors"), true);
  assert.equal(helpers.isFlux2TextEncoderName("renamed_encoder.safetensors"), false);
});

test("FLUX.2 trims H3 LoRAs and preserves other entries", () => {
  const result = trim([
    { name: "minimax_h3_turbo_v4.safetensors", strength: 0.38 },
    { name: "flux-style.safetensors", strength: 1 },
  ]);
  assert.equal(result.changed, true);
  assert.equal(result.renders, 1);
  assert.deepEqual(result.S.loras, [{ name: "flux-style.safetensors", strength: 1 }]);
});

test("non-FLUX.2 mode leaves the LoRA stack unchanged", () => {
  const result = trim([{ name: "minimax_h3_turbo_v4.safetensors", strength: 0.38 }], false);
  assert.equal(result.changed, false);
  assert.equal(result.renders, 0);
  assert.equal(result.S.loras.length, 1);
});
