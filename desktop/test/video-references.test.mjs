// References in Video: which checkpoint each video type lists.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const { files, models } = JSON.parse(fs.readFileSync(new URL("../wizard/models.json", import.meta.url), "utf8"));
const between = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a)));
const FL = "minimax_h3_fl2va_pruned_", REF = "minimax_h3_ref2va_pruned_", INT8 = "int8_convrot.safetensors", W6 = "w6a8.safetensors";

// A <select> as the browser treats it: new options pick the first one, and an unknown value picks none.
class Select {
  options = []; #v = "";
  set innerHTML(html) { this.options = [...html.matchAll(/value="([^"]*)"/g)].map((m) => m[1]); this.#v = this.options[0] ?? ""; }
  get value() { return this.#v; }
  set value(v) { this.#v = this.options.includes(v) ? v : ""; }
}
function menu(installed) {
  const els = {}, el = (id) => (els[id] ??= new Select()), store = {}, S = { mode: "video" }, form = { vmode: "t2v" };
  const src = between("const isH3VideoModelName", "/* The H3 Studio nodes' own shapes") + between("function fill(", "async function loadInfo")
    + between("function fillModeOptions", "/* ───────── form snapshots");
  const env = { S, document: { getElementById: el }, esc: String, val: (id) => el(id).value, radio: () => form.vmode, renderLoras() {},
    group: () => "video", DEFAULTS: { video: { sampler: "euler" } }, load: (k, d) => store[k] ?? d, save: (k, v) => { store[k] = v; },
    opts: (node) => (node === "UNETLoader" ? installed : []) };
  const fillMode = new Function(...Object.keys(env), `${src}; return fillModeOptions;`)(...Object.values(env));
  return { S, el: el("model"), type(vm) { form.vmode = vm; fillMode(); return el("model").value; } };
}

test("each video type lists only the checkpoint made for it, and keeps the same build", () => {
  const m = menu([FL + INT8, FL + W6, REF + INT8, REF + W6, "minimax_h3_image_pruned_w4a8.safetensors"]);
  assert.equal(m.type("t2v"), FL + INT8);
  m.el.value = FL + W6;
  assert.equal(m.type("ref"), REF + W6);
  assert.deepEqual(m.el.options, [REF + INT8, REF + W6]);
  assert.equal(m.type("firstlast"), FL + W6);
  assert.deepEqual(m.el.options, [FL + INT8, FL + W6]);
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
