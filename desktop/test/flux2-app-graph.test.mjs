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

function build(model, steps) {
  const values = {
    model, te: "qwen_3_4b.safetensors", vae: "flux2-vae.safetensors",
    prompt: "A mug on a desk", steps, sampler: "euler", prefix: "test",
  };
  const builder = new Function(
    "g", "seed", "val", "S", "imgCanvas", "r32", "MB", "opts", "flux2Distilled", "L",
    `${source}\nreturn buildFlux2KleinImage(g, seed);`,
  );
  return builder(
    makeGraph(), 42, (id) => values[id], { loras: [] }, () => [1024, 1024], (x) => x, 1024 ** 2,
    () => ["euler"], () => !model.includes("base"), (k, i = 0) => [k, i],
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
