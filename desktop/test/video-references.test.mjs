// References in Video: which checkpoint each video type lists, and how reference clips reach H3 at 24 fps.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const { files, models } = JSON.parse(fs.readFileSync(new URL("../wizard/models.json", import.meta.url), "utf8"));
const between = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a)));
const FL = "minimax_h3_fl2va_pruned_", REF = "minimax_h3_ref2va_pruned_", INT8 = "int8_convrot.safetensors", W6 = "w6a8.safetensors";

// A <select> as the browser treats it: new options pick the first one, and an unknown value picks none.
class Select {
  tagName = "SELECT"; options = []; #v = "";
  set innerHTML(html) { this.options = [...html.matchAll(/value="([^"]*)"/g)].map((m) => ({ value: m[1] })); this.#v = this.names[0] ?? ""; }
  get names() { return this.options.map((o) => o.value); }
  get value() { return this.#v; }
  set value(v) { this.#v = this.names.includes(v) ? v : ""; }
}
function menu(installed) {
  const els = {}, el = (id) => (els[id] ??= new Select()), store = {}, form = { vmode: "t2v" }, toasts = [], nothing = () => {};
  const S = { mode: "video", sel: new Set(), lists: { refVid: [] } };
  const src = between("const isH3VideoModelName", "/* The H3 Studio nodes' own shapes") + between("function fill(", "async function loadInfo")
    + between("function fillModeOptions", "/* ───────── form snapshots") + between("const shapeOf", "const load = ")
    + between("function applySnap(s)", "const persistForm") + between("function restore(run)", "function modal(html)");
  const env = { S, document: { getElementById: el }, esc: String, val: (id) => el(id).value, radio: () => form.vmode, renderLoras: nothing,
    setVal: (id, v) => { el(id).value = v; }, $$: () => [], toast: (...t) => toasts.push(t.join(" ")),
    $: (q) => ({ set checked(_) { form.vmode = q.match(/value="(.+)"/)[1]; } }),   // picks a radio button
    renderLayout: nothing, placeAllSegs: nothing, updateBulk: nothing, changed: nothing, persistForm: nothing, syncLastModel: nothing, mossTask: nothing,
    group: () => "video", DEFAULTS: { video: { sampler: "euler" } }, load: (k, d) => store[k] ?? d, save: (k, v) => { store[k] = v; },
    opts: (node) => (node === "UNETLoader" ? installed : []) };
  const page = new Function(...Object.keys(env), `${src}; return { fillModeOptions, restore };`)(...Object.values(env));
  return { S, el: el("model"), type(vm) { form.vmode = vm; page.fillModeOptions(); return el("model").value; },
    restore(vm, model) {
      toasts.length = 0;
      page.restore({ seed: 1, restore: { mode: "video", form: { v: { "radio:vmode": vm, model } }, lists: {}, guides: [] } });
      return { type: form.vmode, model: el("model").value, toasts: [...toasts] };
    } };
}

test("each video type lists only the checkpoint made for it, and keeps the same build", () => {
  const m = menu([FL + INT8, FL + W6, REF + INT8, REF + W6, "minimax_h3_image_pruned_w4a8.safetensors"]);
  assert.equal(m.type("t2v"), FL + INT8);
  m.el.value = FL + W6;
  assert.equal(m.type("ref"), REF + W6);
  assert.deepEqual(m.el.names, [REF + INT8, REF + W6]);
  assert.equal(m.type("firstlast"), FL + W6);
  assert.deepEqual(m.el.names, [FL + INT8, FL + W6]);
  assert.equal(m.S.modelsFor, "firstlast");
});

test("without the reference checkpoint References lists nothing, and going back restores the choice", () => {
  const m = menu([FL + INT8, FL + W6]);
  m.type("t2v"); m.el.value = FL + W6; m.type("first");
  assert.equal(m.type("ref"), "");
  assert.equal(m.type("t2v"), FL + W6);
});

test("a file whose name says neither checkpoint is offered for every video type", () => {
  const m = menu(["my_minimax_h3_merge.safetensors"]);
  for (const vm of ["t2v", "first", "firstlast", "ref"]) assert.equal(m.type(vm), "my_minimax_h3_merge.safetensors");
});

test("restoring a References run made on the text and frames model says which model replaced it", () => {
  for (const from of ["t2v", "ref"]) {
    const m = menu([FL + INT8, FL + W6, REF + INT8, REF + W6]);
    m.type(from);
    const { type, model, toasts } = m.restore("ref", FL + W6);
    assert.equal(type, "ref");
    assert.equal(toasts.length, 1);
    assert.ok(toasts[0].includes(FL + W6) && toasts[0].includes(`${model} is selected instead`), toasts[0]);
    assert.equal(model, REF + W6);   // the run's own build, whatever was selected before
  }
  const other = menu([FL + W6, REF + INT8]);
  assert.ok(other.restore("ref", FL + W6).toasts[0].includes(`${REF + INT8} is selected instead`));
  const none = menu([FL + INT8, FL + W6]);
  none.type("t2v");
  const { model, toasts } = none.restore("ref", FL + W6);
  assert.equal(model, "");
  assert.match(toasts.join(), /No model that fits is selected/);
});

test("restoring a run whose model fits its video type brings that model back without a notice", () => {
  for (const [vm, file] of [["ref", REF + W6], ["first", FL + W6]]) for (const from of ["t2v", "ref"]) {
    const m = menu([FL + INT8, FL + W6, REF + INT8, REF + W6]);
    m.type(from);
    assert.deepEqual(m.restore(vm, file), { type: vm, model: file, toasts: [] });
  }
});

test("reference clips are refused before the run on a ComfyUI that cannot join different frame rates", () => {
  const src = between("const comfyBefore", "function refFrames(") + between("const noVideoModel", "/* ───────── toasts");
  const blocked = (comfy, { clips = 1, vm = "ref", info = { ConcatenateVideo: {} } } = {}) => {
    const S = { mode: "video", comfy, info, guides: [], lists: { refVid: Array(clips).fill({}), first: [{}], last: [{}] } };
    const errs = new Function("S", "val", "radio", "mossImage", `${src}; return check();`)(S, () => "set", () => vm, () => false);
    assert.ok(errs.every((e) => /need ComfyUI 0\.46/.test(e)), errs.join());
    return errs.length > 0;
  };
  for (const v of ["0.43.0", "0.44.2", "0.45.6"]) assert.ok(blocked(v), v);
  for (const v of ["0.46.0", "v0.46.1", "0.49.0", "0.100.0", "1.0.0", ""]) assert.ok(!blocked(v), v);
  assert.ok(blocked("", { info: {} }), "a ComfyUI without the node");
  assert.ok(!blocked("0.45.6", { clips: 0 }) && !blocked("0.45.6", { vm: "first" }), "nothing to convert");
});

test("the message for a missing model names a set the app offers, and its file", () => {
  const msg = (vm, window) => new Function("window", `${between("const noVideoModel", "function check()")}; return noVideoModel;`)(window)(vm);
  for (const [vm, file] of [["ref", REF + W6], ["t2v", FL + W6]]) {
    const label = msg(vm, { sutdio: { models: {} } }).match(/download "(.+)"/)[1];
    const set = Object.values(models).find((x) => x.label === label);
    assert.ok(set?.files.includes(file), label);
    assert.ok(msg(vm, {}).includes(file));
    assert.equal(files[file].subfolder, "diffusion_models");
  }
});

function graph({ refVid = [], soundtrack = true }) {
  const v = { model: REF + W6, vWidth: 1344, vHeight: 768, vSec: 5, refSize: "match", refVidAudio: soundtrack, vFps: 24, vBits: "auto", steps: 20 };
  const S = { loras: [], guides: [], lists: { refImg: [], refVid, refAud: [], first: [], last: [] } };
  const src = between("function Graph()", "function buildImage(") + between("/* H3 takes every reference clip", "const build = seed");
  return new Function("val", "S", "radio", "r32", "frameCount", "loaderName", `${src}; return buildVideo(1);`)(
    (id) => v[id] ?? "", S, () => "ref", (x) => x, () => 124, (a) => a.filename);
}

test("a reference clip goes in at 24 fps, and its soundtrack is left alone", () => {
  const g = graph({ refVid: [{ filename: "a.mp4" }, { filename: "b.mp4" }] });
  const cond = Object.values(g).find((n) => n.class_type === "MiniMaxH3ReferenceToVideo").inputs;
  for (const [i, name] of ["a.mp4", "b.mp4"].entries()) {
    const pick = g[cond[`ref_videos.ref_video_${i}`][0]];
    assert.equal(pick.class_type, "ComfySwitchNode");
    const [source, port] = pick.inputs.on_true;           // already 24 fps: the clip's own frames
    assert.deepEqual([g[source].class_type, port], ["GetVideoComponents", 0]);
    const file = g[source].inputs.video[0];
    assert.equal(g[file].inputs.file, name);
    assert.deepEqual(cond[`ref_video_audios.ref_video_audio_${i}`], [source, 1]);
    const cut = g[pick.inputs.on_false[0]];                // otherwise: joined behind one 24 fps frame, which is dropped
    assert.deepEqual([cut.class_type, cut.inputs.batch_index], ["ImageFromBatch", 1]);
    const joined = g[g[cut.inputs.image[0]].inputs.video[0]].inputs;
    assert.equal(g[joined["videos.video0"][0]].inputs.fps, 24);
    assert.equal(joined["videos.video1"][0], file);
  }
});

test("the soundtrack toggle still decides whether the sound goes in", () => {
  const g = graph({ refVid: [{ filename: "a.mp4" }], soundtrack: false });
  const cond = Object.values(g).find((n) => n.class_type === "MiniMaxH3ReferenceToVideo").inputs;
  assert.ok(!Object.keys(cond).some((k) => k.startsWith("ref_video_audios")));
});
