// Smoke test: the graph matches the app's official H3 path, and every ComfyUI answer
// (refused, failed, out of memory, done) turns into one plain sentence or a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const S = require("../wizard/smoke.js");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const byType = (graph, type) => Object.entries(graph).find(([, node]) => node.class_type === type);

test("every set setup offers has a model, text encoder and VAE for the graph", () => {
  const M = require("../wizard/models.json");
  for (const id of Object.keys(M.models).filter((k) => M.models[k].setup !== false)) {
    const r = S.setRoles(id);
    assert.ok(r.unet && r.te && r.vae, id);
    if (M.models[id].graph === "flux2-klein-4b") assert.match(r.unet, /flux-2-klein-4b/);
    else assert.match(r.unet, /h3_image/); // H3 selects its official path by this name
  }
});

test("a renamed file the student already had is queued under its own name", () => {
  const files = { "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors": { status: "done", path: "C:/m/te.safetensors", as: "te.safetensors" } };
  const r = S.setRoles("h3-int8-nvfp4", undefined, files);
  assert.equal(r.te, "te.safetensors");
  assert.equal(r.unet, "minimax_h3_image_pruned_int8_convrot.safetensors");
});

test("the graph uses the same node types as the app's official image path", () => {
  const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
  const fn = app.slice(app.indexOf("function buildOfficialImage"), app.indexOf("function buildFlux2KleinImage"));
  const appTypes = new Set([...fn.matchAll(/g\.add\('(\w+)'/g)].map((m) => m[1]));
  for (const node of Object.values(S.buildGraph({ unet: "a", te: "b", vae: "c" }))) {
    assert.ok(appTypes.has(node.class_type), `${node.class_type} is not in buildOfficialImage`);
  }
});

test("FLUX.2 smoke graph uses the official distilled settings", () => {
  const graph = S.buildFlux2Graph({ unet: "model.safetensors", te: "encoder.safetensors", vae: "vae.safetensors" }, 42);
  assert.equal(byType(graph, "CLIPLoader")[1].inputs.type, "flux2");
  assert.equal(byType(graph, "CFGGuider")[1].inputs.cfg, 1);
  assert.equal(byType(graph, "Flux2Scheduler")[1].inputs.steps, 4);
  assert.equal(byType(graph, "Flux2Scheduler")[1].inputs.width, 512);
  assert.equal(byType(graph, "EmptyFlux2LatentImage")[1].inputs.height, 512);
  assert.equal(byType(graph, "RandomNoise")[1].inputs.noise_seed, 42);
  const positive = byType(graph, "CLIPTextEncode");
  assert.deepEqual(byType(graph, "ConditioningZeroOut")[1].inputs.conditioning, [positive[0], 0]);
  assert.deepEqual(byType(graph, "SamplerCustomAdvanced")[1].inputs.sigmas, [byType(graph, "Flux2Scheduler")[0], 0]);
});

test("app and wizard share the FLUX.2 node contract", () => {
  const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
  const fn = app.slice(app.indexOf("function buildFlux2KleinImage"), app.indexOf("function buildVideo"));
  const appTypes = new Set([...fn.matchAll(/g\.add\('(\w+)'/g)].map((m) => m[1]));
  for (const node of Object.values(S.buildFlux2Graph({ unet: "a", te: "b", vae: "c" }))) {
    assert.ok(appTypes.has(node.class_type), `${node.class_type} is not in buildFlux2KleinImage`);
  }
});

test("firstSentence keeps it to one line", () => {
  assert.equal(S.firstSentence("Allocation failed. Tried 2 GB.\nTraceback..."), "Allocation failed.");
  assert.equal(S.firstSentence(""), "ComfyUI could not run the test image.");
});

test("missing model files are named plainly", () => {
  const r = S.rejection({ error: { type: "prompt_outputs_failed_validation", message: "Prompt outputs failed validation" },
                          node_errors: { 1: { class_type: "UNETLoader", errors: [{ message: "Value not in list", details: "unet_name: 'x' not in []" }] } } });
  assert.match(r.message, /cannot see the model files/);
  assert.match(r.detail, /not in list/);
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function comfy(historyAfter) {
  let polls = 0;
  return async (url, opts) => {
    if (url.endsWith("/prompt")) {
      const graph = JSON.parse(opts.body).prompt;
      assert.equal(graph[6].inputs.steps, 4);
      return json({ prompt_id: "p1" });
    }
    polls++;
    return json(polls < 2 ? {} : { p1: historyAfter });
  };
}

test("a FLUX.2 run queues the profile graph", async () => {
  let queued;
  const fetchImpl = async (url, opts) => {
    if (url.endsWith("/prompt")) {
      queued = JSON.parse(opts.body).prompt;
      return json({ prompt_id: "p1" });
    }
    return json({ p1: { status: { status_str: "success", completed: true },
                         outputs: { 13: { images: [{ filename: "flux.png", type: "output" }] } } } });
  };
  const r = await S.run({ model: "flux2-klein-4b-fp8", fetchImpl, pollMs: 1 });
  assert.equal(r.ok, true);
  assert.equal(byType(queued, "Flux2Scheduler")[1].inputs.steps, 4);
  assert.equal(byType(queued, "CLIPLoader")[1].inputs.type, "flux2");
});

test("a finished image passes", async () => {
  const fetchImpl = comfy({ status: { status_str: "success", completed: true },
                            outputs: { 8: { images: [{ filename: "sutdio-setup-check_00001_.png", type: "output" }] } } });
  const r = await S.run({ model: "h3-w4a8", fetchImpl, pollMs: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.image.filename, "sutdio-setup-check_00001_.png");
});

test("out of memory gets its own sentence", async () => {
  const fetchImpl = comfy({ status: { status_str: "error", completed: false, messages: [
    ["execution_start", {}],
    ["execution_error", { exception_type: "torch.OutOfMemoryError", exception_message: "CUDA out of memory. Tried to allocate 2.00 GiB.", traceback: ["line 1"] }],
  ] } });
  const r = await S.run({ model: "h3-w4a8", fetchImpl, pollMs: 1 });
  assert.equal(r.ok, false);
  assert.match(r.message, /ran out of memory/);
  assert.match(r.detail, /Tried to allocate/);
});

test("ComfyUI down and a timeout both fail with a sentence", async () => {
  const down = await S.run({ model: "h3-w4a8", fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  assert.match(down.message, /not answering/);
  const slow = await S.run({ model: "h3-w4a8", fetchImpl: comfy({ status: {} }), pollMs: 1, timeoutMs: 30 });
  assert.match(slow.message, /did not finish/);
});
