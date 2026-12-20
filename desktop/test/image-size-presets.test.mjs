// The size presets of static/app.js: H3 Image offers a draft and a 16 MP final, other models
// keep 3 MP, and a preset always takes effect, even when custom pixels were selected.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const source = app.slice(app.indexOf("function imageSize"), app.indexOf("/* ───────── LoRA stack"));

function presets({ mode = "t2i", official = false, flux2 = false, moss = false, values = {} } = {}) {
  const v = { mp: 3, aspect: "1:1 square", ...values };
  const S = { mode, loras: [], mpChosen: false };
  const buttons = [];
  const box = { append: (b) => buttons.push(b), set innerHTML(_) { buttons.length = 0; } };
  const scope = {
    S, val: (k) => v[k], setVal: (k, x) => { v[k] = x; }, $: () => box, document: { createElement: () => ({}) },
    officialImage: () => official, flux2Klein4B: () => flux2, flux2Distilled: () => true,
    mossImage: () => moss, compactImage: () => flux2 || moss, mossTask: () => "t2i", setMossDefaults() {},
    MOSS_TASKS: { t2i: { steps: 25, cfg: 2.5 } }, turboLora: () => undefined,
    setFlux2Defaults() {}, renderLoras() {}, persistForm() {}, refresh() {},
  };
  new Function(...Object.keys(scope), source + "\nrenderPresets();")(...Object.values(scope));
  const click = (re) => buttons.find((b) => re.test(b.textContent)).onclick();
  return { v, S, click, labels: buttons.map((b) => b.textContent).filter((t) => /Draft|Final/.test(t)) };
}

test("H3 Image offers 4 MP drafts and a 16 MP final", () => {
  const p = presets({ official: true });
  assert.deepEqual(p.labels, ["Draft · 4 MP", "Final · 16 MP, slower"]);
  p.click(/Final/);
  assert.equal(p.v.mp, 16);
  assert.equal(p.S.mpChosen, true);
  p.click(/Draft/);
  assert.equal(p.v.mp, 4);
});

test("other models keep the 3 MP final", () => {
  assert.deepEqual(presets({ flux2: true }).labels, ["Final · 3 MP"]);
  assert.deepEqual(presets().labels, ["Final · 3 MP"]);
});

test("MOSS-Image offers 2 MP, the largest size its authors recommend", () => {
  const p = presets({ moss: true });
  assert.deepEqual(p.labels, []);
  p.click(/Small text/);
  assert.equal(p.v.mp, 2);
});

test("a size preset leaves custom pixels, which ignore megapixels", () => {
  const aspectAfter = (o) => { const p = presets({ ...o, values: { aspect: "custom pixels" } }); p.click(/Final/); return p.v.aspect; };
  assert.equal(aspectAfter({ official: true }), "1:1 square");
  assert.equal(aspectAfter({ flux2: true }), "1:1");
  assert.equal(aspectAfter({ official: true, mode: "i2i" }), "source image");
  const kept = presets({ official: true, values: { aspect: "16:9" } });
  kept.click(/Final/);
  assert.equal(kept.v.aspect, "16:9");
});
