// Browser graph checks use the real builder with mocked form values and no ComfyUI connection.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
const source = app.slice(app.indexOf("function buildFlux2KleinImage"), app.indexOf("function buildVideo"));

function makeGraph() {
  let n = 0;
  const p = {};
  return { p, add(cls, inputs) { const k = String(++n); p[k] = { class_type: cls, inputs }; return k; } };
}

function build(model, steps, mode = "t2i", pictures = []) {
  const values = {
    model, te: "qwen_3_4b.safetensors", vae: "flux2-vae.safetensors",
    prompt: "A mug on a desk", steps, sampler: "euler", prefix: "test",
  };
  const builder = new Function(
    "g", "seed", "val", "S", "imgCanvas", "r32", "MB", "opts", "flux2Distilled", "L", "loaderName",
    `${source}\nreturn buildFlux2KleinImage(g, seed);`,
  );
  return builder(
    makeGraph(), 42, (id) => values[id], { loras: [], mode, lists: { i2i: pictures, multi: pictures } }, () => [1024, 1024], (x) => x, 1024 ** 2,
    () => ["euler"], () => !model.includes("base"), (k, i = 0) => [k, i], (a) => a.filename,
  );
}

const byType = (graph, type) => Object.values(graph).find((node) => node.class_type === type);
const idOfType = (graph, type) => Object.keys(graph).find((id) => graph[id].class_type === type);

test("browser FLUX.2 distilled graph uses CFG 1, four steps and matching latent size", () => {
  const graph = build("flux-2-klein-4b-fp8.safetensors", 4);
  assert.equal(byType(graph, "CLIPLoader").inputs.type, "flux2");
  assert.equal(byType(graph, "CFGGuider").inputs.cfg, 1);
  assert.equal(byType(graph, "Flux2Scheduler").inputs.steps, 4);
  assert.equal(byType(graph, "Flux2Scheduler").inputs.width, 1024);
  assert.equal(byType(graph, "EmptyFlux2LatentImage").inputs.height, 1024);
  assert.equal(byType(graph, "RandomNoise").inputs.noise_seed, 42);
  assert.equal(byType(graph, "ConditioningZeroOut").inputs.conditioning[0], idOfType(graph, "CLIPTextEncode"));
  assert.equal(byType(graph, "VAEDecode").inputs.samples[0], idOfType(graph, "SamplerCustomAdvanced"));
});

test("browser FLUX.2 base graph uses CFG 5, twenty steps and an empty negative encoder", () => {
  const graph = build("flux-2-klein-base-4b.safetensors", 20);
  assert.equal(byType(graph, "CFGGuider").inputs.cfg, 5);
  assert.equal(byType(graph, "Flux2Scheduler").inputs.steps, 20);
  const encoders = Object.values(graph).filter((node) => node.class_type === "CLIPTextEncode");
  assert.equal(encoders.length, 2);
  assert.equal(encoders[1].inputs.text, "");
  assert.equal(byType(graph, "ConditioningZeroOut"), undefined);
});

// Follow a conditioning input back through its reference latents; returns the picture
// filenames in the order the model receives them, and the node the chain starts from.
function references(graph, id) {
  const files = [];
  let node = graph[id];
  while (node.class_type === "ReferenceLatent") {
    const encoded = graph[node.inputs.latent[0]];
    assert.equal(encoded.class_type, "VAEEncode");
    const scaled = graph[encoded.inputs.pixels[0]];
    assert.equal(scaled.class_type, "ImageScaleToTotalPixels");
    assert.equal(scaled.inputs.megapixels, 1);
    assert.equal(scaled.inputs.resolution_steps, 32);
    files.unshift(graph[scaled.inputs.image[0]].inputs.image);
    node = graph[node.inputs.conditioning[0]];
  }
  return { files, root: node };
}

const picture = (filename) => ({ filename });

test("text to image adds no reference latents even when edit tabs hold pictures", () => {
  const graph = build("flux-2-klein-4b-fp8.safetensors", 4, "t2i", [picture("a.png")]);
  assert.equal(byType(graph, "ReferenceLatent"), undefined);
  assert.equal(byType(graph, "LoadImage"), undefined);
});

for (const [name, model, steps, negative] of [
  ["distilled", "flux-2-klein-4b-fp8.safetensors", 4, "ConditioningZeroOut"],
  ["base", "flux-2-klein-base-4b.safetensors", 20, "CLIPTextEncode"],
]) {
  for (const [mode, files] of [["i2i", ["a.png"]], ["multi", ["a.png", "b.png", "c.png", "d.png"]]]) {
    test(`FLUX.2 ${name} ${mode} gives both conditionings every picture in order`, () => {
      const graph = build(model, steps, mode, files.map(picture));
      const guider = byType(graph, "CFGGuider").inputs;
      const pos = references(graph, guider.positive[0]), neg = references(graph, guider.negative[0]);
      assert.deepEqual(pos.files, files);
      assert.deepEqual(neg.files, files);
      assert.equal(pos.root.inputs.text, "A mug on a desk");
      assert.equal(neg.root.class_type, negative);
      // Each picture is loaded and encoded once, shared by both chains.
      assert.equal(Object.values(graph).filter((n) => n.class_type === "VAEEncode").length, files.length);
      assert.equal(byType(graph, "SamplerCustomAdvanced").inputs.latent_image[0], idOfType(graph, "EmptyFlux2LatentImage"));
    });
  }
}
