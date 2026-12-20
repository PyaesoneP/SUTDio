// MOSS-Image checks run the real graph builders, layout compiler and model switches of static/app.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const between = (a, b) => app.slice(app.indexOf(a), app.indexOf(b));
const helpers = between("const isFlux2KleinName", "const S = {");
const builders = between("const mossAdapter =", "function buildVideo");
const taskSync = between("function syncMossTask", "function followPicture");
const expand = between("const MOSS_EXPAND", "async function waitForText");
const graphFn = between("function Graph()", "function buildImage");
const SFT = "moss_image_sft_int8_convrot.safetensors", TE = "qwen3.5_9b_w4a8_gptq.safetensors";
const LORAS = ["moss_image_edit_lora_rank_64_bf16.safetensors", "moss_image_color_depth_control.safetensors"];
const NODES = { TextEncodeMOSSImageEdit: {}, MOSSImageControl: {}, LoadMoGeModel: {} };
const pic = (filename, w = 1200, h = 800) => ({ filename, w, h });

function app_({ mode = "t2i", values = {}, lists = {}, layout = [], loras = LORAS, moge = ["moge_3_vitl_fp16.safetensors"], info = NODES, encoders = ["qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", TE] } = {}) {
  const v = { model: SFT, profile: "auto", te: TE, vae: "flux2-vae.safetensors", prompt: "A quiet harbour", steps: 25, sampler: "er_sde",
    scheduler: "simple", mossCfg: 2.5, mossSlg: true, mossNeg: "watermark", prefix: "t", mp: 1, aspect: "1:1",
    ctlKind: "outline", ctlStrength: 1, ctlEnd: 0.6, ...values };
  const S = { mode, info, loras: [], layout, lists: { i2i: [], multi: [], control: [], regions: [], ...lists } };
  const scope = { S, val: (k) => v[k], setVal: (k, x) => { v[k] = x; }, persistForm() {}, r32: (x) => Math.round(x / 32) * 32, MB: 1048576,
    imgCanvas: () => [1248, 832], loaderName: (a) => a.filename,
    opts: (node) => node === "LoadMoGeModel" ? moge : node === "CLIPLoader" ? encoders : loras };
  const api = new Function(...Object.keys(scope), `${helpers}\n${graphFn}\n${builders}\n${taskSync}\n${expand}
    return { build: (seed) => buildMossImage(Graph(), seed), mossErrors, mossLayoutPrompt, setMossDefaults, syncMossTask, buildExpand, expandInstructions, canExpand, expandEncoder, autoExpandModel, expandModels, missingWords,
      samplingProfileForProfiles, isProfileFamilyChange, profileForName, textEncoderFamily };`)(...Object.values(scope));
  return { ...api, v, S };
}
const all = (g, type) => Object.values(g).filter((n) => n.class_type === type);
const one = (g, type) => { const found = all(g, type); assert.equal(found.length, 1, type); return found[0].inputs; };
// The model patches between the loader and the sampler, in order.
function patches(g) {
  const out = [];
  for (let n = g[one(g, "KSampler").model[0]]; n.class_type !== "UNETLoader"; n = g[n.inputs.model[0]]) out.unshift(n);
  return out;
}

test("text to image follows the official template", () => {
  const g = app_().build(7);
  assert.equal(one(g, "CLIPLoader").type, "moss_image");
  const k = one(g, "KSampler");
  assert.deepEqual([k.seed, k.steps, k.cfg, k.sampler_name, k.scheduler], [7, 25, 2.5, "er_sde", "simple"]);
  assert.equal(g[k.positive[0]].inputs.text, "A quiet harbour");
  assert.equal(g[k.negative[0]].inputs.text, "watermark");
  const [slg, ...rest] = patches(g);
  assert.deepEqual(rest, []);
  assert.deepEqual([slg.inputs.single_layers, slg.inputs.double_layers, slg.inputs.end_percent], ["22", "", 0.5]);
  assert.deepEqual(patches(app_({ values: { mossSlg: false } }).build(1)), []);
});

test("layout boxes compile to the JSON of ComfyUI's layout node", () => {
  // Expected boxes: the authors' documented example, a 1536x1024 canvas with a cup at [176,224,800,864].
  const box = { kind: "object", desc: "A cup", text: "", x: 100 * 176 / 1536, y: 100 * 224 / 1024, w: 100 * 624 / 1536, h: 100 * 640 / 1024 };
  const words = { kind: "text", desc: "", text: "把日常，\n过成诗。", x: 0, y: 0, w: 100, h: 33.3 };
  const out = JSON.parse(app_().mossLayoutPrompt(" A studio photo ", [box, words], 1536, 1024));
  assert.deepEqual(out.items[0], { label: "object", caption: "A cup", bbox: [-288, -592, 352, 32] });
  assert.equal(out.items[1].text, "把日常，\n过成诗。");
  assert.deepEqual(out.items[1].bbox, [-512, -768, -171, 768]); // 340.99 rounds outward to 341
  assert.deepEqual([out.summary, out.bbox_coord_space, out.bbox_format], [{ caption: "A studio photo" }, "abs_centralized", "yxyx"]);
  const g = app_({ layout: [box] }).build(1);
  assert.equal(JSON.parse(g[one(g, "KSampler").positive[0]].inputs.text).items.length, 1);
});

for (const [mode, files] of [["i2i", ["a.png"]], ["multi", ["a.png", "b.png", "c.png"]]]) {
  test(`${mode} loads the edit adapter and gives both prompts every picture in order`, () => {
    const g = app_({ mode, lists: { [mode]: files.map((f) => pic(f)) }, values: { aspect: "source image" }, layout: [{}] }).build(1);
    const k = one(g, "KSampler"), source = (link) => g[g[link[0]].inputs.image[0]].inputs.image;
    for (const id of [k.positive[0], k.negative[0]]) {
      const n = g[id].inputs;
      assert.equal(n.edit_format, "Moss-Image-Edit");
      assert.deepEqual(files.map((_, i) => source(n[`images.image_${i}`])), files);
      assert.equal(n[`images.image_${files.length}`], undefined);
      const first = g[n["images.image_0"][0]];
      assert.deepEqual([first.class_type, first.inputs.width, first.inputs.height], ["ImageScale", 1248, 832]); // the size of the result
    }
    assert.deepEqual([g[k.positive[0]].inputs.prompt, g[k.negative[0]].inputs.prompt], ["A quiet harbour", "watermark"]);
    const [lora, slg] = patches(g);
    assert.equal(lora.inputs.lora_name, LORAS[0]);
    assert.deepEqual([slg.inputs.single_layers, slg.inputs.end_percent], ["22", 1]);
  });
}

test("following a picture adds the control adapter and a map made from that picture", () => {
  const g = app_({ lists: { control: [pic("pose.png")] } }).build(1);
  assert.deepEqual(patches(g).map((n) => n.class_type),
    ["LoraLoaderModelOnly", "TemporalScoreRescaling", "ModelSamplingAuraFlow", "SkipLayerGuidanceDiTSimple"]);
  assert.equal(patches(g)[0].inputs.lora_name, LORAS[1]);
  assert.equal(patches(g)[3].inputs.single_layers, "24");
  const c = one(g, "MOSSImageControl"), k = one(g, "KSampler");
  assert.equal(g[k.positive[0]].class_type, "MOSSImageControl");
  assert.deepEqual([k.positive[1], k.negative[1], c.end_percent, c.color_map], [0, 1, 0.6, undefined]);
  assert.equal(g[c.depth_map[0]].inputs.output, "mask");
  const depth = app_({ lists: { control: [pic("pose.png")] }, values: { ctlKind: "depth" } }).build(1);
  assert.equal(one(depth, "MoGeRender").output, "depth");
});

test("ready-made maps skip the estimator, and a description-only picture never reaches the model", () => {
  const maps = app_({ lists: { control: [pic("d.png")], regions: [pic("r.png")] }, values: { ctlKind: "map" } }).build(1);
  assert.deepEqual(all(maps, "LoadMoGeModel"), []);
  const c = one(maps, "MOSSImageControl");
  assert.equal(maps[maps[c.depth_map[0]].inputs.image[0]].inputs.image, "d.png");
  assert.equal(maps[maps[c.color_map[0]].inputs.image[0]].inputs.image, "r.png");
  const idea = app_({ lists: { control: [pic("d.png")] }, values: { ctlKind: "idea" } });
  assert.deepEqual(all(idea.build(1), "LoadImage"), []);
  assert.deepEqual(idea.mossErrors(), []);
});

test("missing files and empty boxes are explained before anything is queued", () => {
  const edit = { mode: "i2i", lists: { i2i: [pic("a.png")] } }, follow = { lists: { control: [pic("a.png")] } };
  assert.deepEqual(app_(edit).mossErrors(), []);
  assert.match(app_({ ...edit, loras: [] }).mossErrors()[0], /moss_image_edit_lora/);
  assert.match(app_({ ...follow, loras: [] }).mossErrors()[0], /moss_image_color_depth_control/);
  assert.match(app_({ ...follow, moge: [] }).mossErrors()[0], /moge_3/);
  assert.match(app_({ ...edit, info: {} }).mossErrors()[0], /too old/);
  assert.match(app_({ layout: [{ kind: "text", text: " ", desc: "red" }] }).mossErrors()[0], /Layout box 1 is empty. Add its words/);
});

test("each task starts from its own official settings", () => {
  const defaults = (o) => { const a = app_(o); a.setMossDefaults(); return [a.v.steps, a.v.sampler, a.v.scheduler, a.v.mossCfg]; };
  assert.deepEqual(defaults(), [25, "er_sde", "simple", 2.5]);
  assert.deepEqual(defaults({ lists: { control: [pic("a.png")] } }), [25, "er_sde", "simple", 3]);
  assert.deepEqual(defaults({ mode: "i2i" }), [30, "euler", "normal", 4]);
});

test("switching models recognises MOSS-Image as its own family", () => {
  const a = app_();
  assert.equal(a.profileForName(SFT), "moss");
  assert.equal(a.profileForName("moss_image_base_bf16.safetensors"), "moss");
  assert.equal(a.textEncoderFamily(TE), "moss");
  assert.equal(a.isProfileFamilyChange("moss", "flux2-distilled"), true);
  assert.equal(a.samplingProfileForProfiles("h3", "moss", 6, "euler"), "moss");
  assert.equal(a.samplingProfileForProfiles("moss", "flux2-distilled", 25, "er_sde"), "flux2");
  assert.equal(a.samplingProfileForProfiles("moss", "h3", 30, "euler", "i2i", "minimax_h3_image.safetensors"), "h3-official");
  assert.equal(a.samplingProfileForProfiles("moss", "h3", 40, "euler"), null); // custom sampling kept
});

test("Expand sends the idea to the text encoder and notices lost wording", () => {
  const a = app_(), g = a.buildExpand('A poster that says "OPEN DAY"', [pic("idea.png")], 5, "be brief");
  const t = one(g, "TextGenerateV2");
  assert.equal(t.prompt, 'A poster that says "OPEN DAY"');
  assert.equal(t["sampling_mode.seed"], 5);
  assert.ok(t["images.image1"]);
  assert.equal(one(a.buildExpand("x", [], 5, "be brief"), "TextGenerateV2")["images.image1"], undefined);
  assert.deepEqual(a.missingWords('"OPEN DAY" and “Hall 2”', 'It reads "OPEN\nDAY" in red.'), ["Hall 2"]);
});

test("CFG follows the task when a picture comes or goes, but custom sampling is kept", () => {
  const a = app_();
  const step = (control) => { a.S.lists.control = control; a.syncMossTask(); return a.v.mossCfg; };
  a.syncMossTask();
  assert.equal(step([pic("a.png")]), 3);
  assert.equal(step([]), 2.5);
  a.v.mossCfg = 6;
  assert.equal(step([]), 6); // nothing changed, so the user's value stays
  a.v.steps = 40;
  assert.equal(step([pic("a.png")]), 6);
});

test("a saved form brings its layout cards with it, not just the boxes on the stage", () => {
  const S = { layout: [{ kind: "text" }], layoutSel: 0 }, drawn = [];
  const scope = { S, setVal() {}, placeAllSegs() {}, document: { getElementById: () => null }, renderLayout: () => drawn.push(S.layout.length) };
  const apply = new Function(...Object.keys(scope), between("function applySnap", "const persistForm") + "return applySnap;")(...Object.values(scope));
  apply({ v: {}, layout: [{ kind: "text" }, { kind: "object" }] });
  apply({ v: {} }); // saved before layouts existed
  assert.deepEqual(drawn, [2, 0]);
});

test("Undo is offered only while the prompt box still holds the expanded text", () => {
  const S = { expanded: null }, v = { prompt: "short" };
  let mode = "t2i";
  const can = new Function("S", "val", "canExpand", between("const canUndoExpand", "function syncMossPanels") + "return canUndoExpand;")(S, (k) => v[k], () => mode === "t2i");
  assert.equal(can(), false);
  S.expanded = { before: "short", after: "long" }; v.prompt = "long";
  assert.equal(can(), true);
  mode = "i2i";
  assert.equal(can(), false);
  mode = "t2i"; v.prompt = "a builder prompt written under another model";
  assert.equal(can(), false);
});

test("H3 expands with Qwen3.5, not with its own encoder, and never sends MOSS-Image's picture settings", () => {
  const h3 = { model: "minimax_h3_image_pruned_nvfp4.safetensors", te: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors" };
  const a = app_({ values: h3 }), g = a.buildExpand("a cat", [], 5, "be brief");
  assert.deepEqual([one(g, "CLIPLoader").clip_name, one(g, "CLIPLoader").type], [TE, "minimax"]);
  assert.equal(one(g, "PrimitiveStringMultiline").value, "be brief");
  assert.equal(a.canExpand(), true);
  assert.equal(app_({ values: h3, encoders: [h3.te] }).expandEncoder(), undefined);
  for (const mode of ["i2i", "multi"]) {
    assert.equal(app_({ values: h3, mode }).canExpand(), true);
    assert.equal(app_({ mode }).canExpand(), false); // MOSS-Image edits have not been tested with it
  }
  assert.equal(app_({ mode: "video" }).canExpand(), false);
  assert.equal(app_({ values: { model: "flux-2-klein-4b-fp8.safetensors" } }).canExpand(), false);
});

test("a quote split into separate lines is not reported as lost, but a changed one is", () => {
  const { missingWords } = app_(), before = 'A notice: "Blue, wooden handle. Return to Block 5"';
  assert.deepEqual(missingWords(before, 'It reads "Blue, wooden handle." and, below, "Return to Block 5".'), []);
  assert.deepEqual(missingWords(before, 'It reads "Blue, wooden handle." and, below, "Return to Block 6".'), ["Blue, wooden handle. Return to Block 5"]);
});

test("H3 edits are expanded with the whole MIT-licensed edit guide and every picture in order", async (t) => {
  const h3 = { model: "minimax_h3_image_pruned_nvfp4.safetensors" }, asked = [];
  const guide = fs.readFileSync(new URL("../../docs/prompt-guide-edit.md", import.meta.url), "utf8");
  t.mock.method(globalThis, "fetch", async (url) => { asked.push(url); return { ok: true, text: async () => guide }; });
  const a = app_({ values: h3, mode: "multi" }), system = await a.expandInstructions();
  assert.deepEqual(asked, ["/docs/prompt-guide-edit.md"]);
  assert.ok(system.startsWith("# Reference-image edit prompt writing guide")); // the provenance note is for people
  assert.ok(system.includes("### A new poster with exact property transfer") && system.includes("Reply with the prompt only"));
  const g = a.buildExpand("put the cat next to the mug", [pic("mug.png"), pic("cat.png")], 5, system), n = one(g, "TextGenerateV2");
  const file = (k) => g[g[n[k][0]].inputs.image[0]].inputs.image;
  assert.deepEqual([file("images.image1"), file("images.image2"), n["images.image3"]], ["mug.png", "cat.png", undefined]);
  const t2i = app_({ values: h3 });
  assert.notEqual(await t2i.expandInstructions(), await app_().expandInstructions());
});

test("the Expand model menu overrides Automatic, which prefers the official file", () => {
  const h3 = { model: "minimax_h3_image_pruned_nvfp4.safetensors", te: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors" };
  const OTHER = "qwen3.5_9b_another_int8.safetensors", encoders = [OTHER, h3.te, TE];
  const a = app_({ values: h3, encoders });
  assert.deepEqual(a.expandModels(), [OTHER, TE]);
  assert.equal(a.expandEncoder(), TE);                 // not the first by name
  a.S.expandModel = OTHER;
  assert.equal(a.expandEncoder(), OTHER);
  assert.equal(one(a.buildExpand("a cat", [], 5, "x"), "CLIPLoader").clip_name, OTHER);
  const moss = app_({ encoders });
  assert.equal(moss.expandEncoder(), TE);              // its own encoder
  moss.S.expandModel = OTHER;
  assert.equal(moss.expandEncoder(), OTHER);
  const gone = app_({ values: h3, encoders: [h3.te, TE] });
  gone.S.expandModel = OTHER;
  assert.equal(gone.expandEncoder(), TE);              // a removed file falls back
  assert.equal(app_({ values: h3, encoders: [OTHER, h3.te] }).expandEncoder(), OTHER);
});
