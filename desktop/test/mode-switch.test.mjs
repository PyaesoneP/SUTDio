// Switching tabs restores that tab's saved settings. These run the real code from static/app.js on a minimal page.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const between = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a)));
const PICTURE = { filename: "p.png", w: 1600, h: 900 };

function page(mode, { aspect = "source image", lists = {} } = {}) {
  const v = { aspect, mp: 1 }, done = [], stage = { style: {} };
  const S = { mode, layout: [], lists: { i2i: [], multi: [], control: [], regions: [], first: [], last: [], refImg: [], refVid: [], refAud: [], ...lists } };
  const src = between("function imgCanvas()", "function adaptCanvas") + between("function renderLayout()", "function layoutPointer")
    + between("function applySnap(s)", "const persistForm");
  const env = { S, MB: 1048576, r32: (x) => Math.round(x / 32) * 32, val: (id) => v[id], setVal: (id, x) => { v[id] = x; },
    document: { getElementById: (id) => (id in v ? { tagName: "INPUT" } : null) },
    $: (q) => (q === "#layStage" ? stage : { classList: { toggle() {} } }), $$: () => [], placeAllSegs: () => done.push("segments") };
  return { S, v, done, ...new Function(...Object.keys(env), `${src}; return { applySnap, imgCanvas };`)(...Object.values(env)) };
}

test("going back to Video works while Aspect still says source image", () => {
  const p = page("video", { lists: { i2i: [PICTURE] } });
  p.applySnap({ v: { mp: 2 }, mpChosen: true });
  assert.equal(p.imgCanvas(), null);
  assert.equal(p.S.mpChosen, true);            // everything after the layout is restored too
  assert.deepEqual(p.done, ["segments"]);
});

test("source image still follows the picture on the image tabs", () => {
  for (const [mode, list] of [["i2i", "i2i"], ["multi", "multi"], ["t2i", "control"], ["t2i", "regions"]]) {
    assert.deepEqual(page(mode, { lists: { [list]: [PICTURE] } }).imgCanvas(), [1376, 768], `${mode} from ${list}`);
    assert.equal(page(mode).imgCanvas(), null, `${mode} without a picture`);
  }
});
