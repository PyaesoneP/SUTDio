// First-run smoke test for the setup wizard (docs/wizard-spec.md phase 3, issue #21): one
// small generation on the chosen model, queued straight to the local ComfyUI. Each model
// profile has a graph that stays in step with static/app.js. Pass, or one plain sentence
// saying why not.
"use strict";

const { COMFY_PORT } = require("./comfyui");
const MANIFEST = require("./models.json");

const SIZE = 512;
const STEPS = 4;
const TIMEOUT_MS = 15 * 60 * 1000; // the first load reads ~30 GB from disk; slow drives take minutes
const PROMPT = "A white ceramic mug on a wooden desk by a window, soft morning light.";

// The model, text encoder and VAE file names of a set. Explicit roles are used when present,
// otherwise roles come from ComfyUI subfolders. An adopted file keeps its own name
// (files[name].as), which is what ComfyUI lists.
function setRoles(id, manifest = MANIFEST, files = {}) {
  const model = manifest.models[id];
  const roles = {};
  if (model.roles) {
    for (const [role, name] of Object.entries(model.roles)) {
      roles[role] = (files[name] && files[name].as) || name;
    }
    return roles;
  }
  for (const name of model.files) {
    const sub = manifest.files[name].subfolder;
    const as = (files[name] && files[name].as) || name;
    if (sub === "diffusion_models") roles.unet = as;
    else if (sub === "text_encoders") roles.te = as;
    else if (sub === "vae") roles.vae = as;
  }
  return roles;
}

function buildH3Graph({ unet, te, vae }, seed = 1) {
  return {
    1: { class_type: "UNETLoader", inputs: { unet_name: unet, weight_dtype: "default" } },
    2: { class_type: "CLIPLoader", inputs: { clip_name: te, type: "minimax", device: "default" } },
    3: { class_type: "VAELoader", inputs: { vae_name: vae } },
    4: { class_type: "MiniMaxH3ImageConditioning",
         inputs: { clip: ["2", 0], vae: ["3", 0], prompt: PROMPT, width: SIZE, height: SIZE } },
    5: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["4", 0] } },
    6: { class_type: "KSampler", inputs: {
      model: ["1", 0], positive: ["4", 0], negative: ["5", 0], latent_image: ["4", 1],
      seed, steps: STEPS, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1,
    } },
    7: { class_type: "VAEDecodeTiled", inputs: { samples: ["6", 0], vae: ["3", 0], tile_size: 1024,
                                                  overlap: 64, temporal_size: 64, temporal_overlap: 8 } },
    8: { class_type: "SaveImage", inputs: { images: ["7", 0], filename_prefix: "sutdio-setup-check" } },
  };
}

function buildGraph(roles, seed = 1, profile = "h3") {
  if (profile === "h3") return buildH3Graph(roles, seed);
  if (profile === "flux2-klein-4b") return buildFlux2Graph(roles, seed);
  throw new Error(`Unknown smoke graph profile: ${profile}`);
}

// Official FLUX.2 Klein 4B distilled text-to-image workflow: CFG 1, four steps,
// Flux2Scheduler and a standard VAE decode. The app builder uses the same node contract.
function buildFlux2Graph({ unet, te, vae }, seed = 1) {
  return {
    1: { class_type: "UNETLoader", inputs: { unet_name: unet, weight_dtype: "default" } },
    2: { class_type: "CLIPLoader", inputs: { clip_name: te, type: "flux2", device: "default" } },
    3: { class_type: "VAELoader", inputs: { vae_name: vae } },
    4: { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: PROMPT } },
    5: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["4", 0] } },
    6: { class_type: "CFGGuider", inputs: {
      model: ["1", 0], positive: ["4", 0], negative: ["5", 0], cfg: 1,
    } },
    7: { class_type: "EmptyFlux2LatentImage", inputs: { width: SIZE, height: SIZE, batch_size: 1 } },
    8: { class_type: "RandomNoise", inputs: { noise_seed: seed } },
    9: { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
    10: { class_type: "Flux2Scheduler", inputs: { steps: STEPS, width: SIZE, height: SIZE } },
    11: { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["8", 0], guider: ["6", 0], sampler: ["9", 0], sigmas: ["10", 0], latent_image: ["7", 0],
    } },
    12: { class_type: "VAEDecode", inputs: { samples: ["11", 0], vae: ["3", 0] } },
    13: { class_type: "SaveImage", inputs: { images: ["12", 0], filename_prefix: "sutdio-setup-check" } },
  };
}

// The first sentence of whatever ComfyUI said went wrong, for the wizard's one-line error.
function firstSentence(text) {
  const line = String(text || "").trim().split(/\r?\n/)[0] || "";
  const m = /^(.{1,240}?[.!?])(\s|$)/.exec(line);
  return (m ? m[1] : line.slice(0, 240)) || "ComfyUI could not run the test image.";
}

// Why a /prompt submission was refused: ComfyUI answers 400 with node_errors.
function rejection(body) {
  const err = body && body.error;
  const nodes = body && body.node_errors ? Object.values(body.node_errors) : [];
  const detail = nodes.flatMap((n) => (n.errors || []).map((e) => `${n.class_type}: ${e.message} ${e.details || ""}`.trim()));
  if (detail.some((d) => /^(UNETLoader|CLIPLoader|VAELoader)/.test(d) && /not in list|value_not_in_list/i.test(d))) {
    return { message: "ComfyUI cannot see the model files. Check that the download finished, then retry.", detail: detail.join("\n") };
  }
  if (err && err.type === "invalid_prompt" && /does not exist|not found/i.test(err.message || "")) {
    return { message: "This ComfyUI version lacks a node the test needs. Run setup again to repair it.",
             detail: [err.message, ...detail].join("\n") };
  }
  return { message: firstSentence((err && err.message) || detail[0]), detail: [err && err.message, ...detail].filter(Boolean).join("\n") };
}

async function run({ model, files = {}, port = COMFY_PORT, fetchImpl = fetch, signal, timeoutMs = TIMEOUT_MS,
                     pollMs = 1500, manifest = MANIFEST } = {}) {
  const base = `http://127.0.0.1:${port}`;
  const definition = manifest.models[model];
  const graph = buildGraph(setRoles(model, manifest, files), Math.floor(Math.random() * 2 ** 31),
                           definition.graph || "h3");
  let res;
  try {
    res = await fetchImpl(`${base}/prompt`, { method: "POST", headers: { "content-type": "application/json" },
                                              body: JSON.stringify({ prompt: graph, client_id: "sutdio-setup" }), signal });
  } catch (e) {
    return { ok: false, message: "ComfyUI is not answering. Retry starts it again.", detail: e.message };
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, ...rejection(body) };
  const id = body.prompt_id;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (signal && signal.aborted) return { ok: false, cancelled: true, message: "Test cancelled." };
    await new Promise((r) => setTimeout(r, pollMs));
    let hist;
    try {
      hist = await (await fetchImpl(`${base}/history/${id}`, { signal })).json();
    } catch {
      continue; // a busy ComfyUI may miss a poll while it loads weights
    }
    const entry = hist && hist[id];
    if (!entry) continue;
    const status = entry.status || {};
    if (status.status_str === "error") {
      const msg = (status.messages || []).find(([type]) => type === "execution_error");
      const info = msg ? msg[1] : {};
      const text = `${info.exception_type || ""}: ${info.exception_message || ""}`.trim();
      const oom = /out of memory|OutOfMemory|CUDA error: out of memory/i.test(text);
      return { ok: false, message: oom
        ? "The GPU ran out of memory on the test image. A smaller model set may fit this machine."
        : firstSentence(info.exception_message), detail: [text, ...(info.traceback || [])].join("\n") };
    }
    const images = Object.values(entry.outputs || {}).flatMap((o) => o.images || []);
    if (status.completed && images.length) {
      return { ok: true, image: images[0], seconds: Math.round((Date.now() - started) / 1000) };
    }
  }
  return { ok: false, message: `The test image did not finish within ${Math.round(timeoutMs / 60000)} minutes.`, detail: "" };
}

module.exports = { buildGraph, buildH3Graph, buildFlux2Graph, setRoles, firstSentence, rejection, run };
