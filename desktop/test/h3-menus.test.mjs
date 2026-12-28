// What the MiniMax H3 menus offer on a ComfyUI without the H3 Studio nodes, as the wizard installs it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const src = app.slice(app.indexOf("const isH3VideoModelName"), app.indexOf("const isSupportedImageModelName"));
const load = (opts) => new Function("opts", `${src}; return { h3Aspects, isH3VideoModelName };`)(opts);

test("H3 offers shapes without the H3 Studio nodes, and follows the source picture in edits", () => {
  const { h3Aspects } = load(() => []);
  assert.equal(h3Aspects("t2i")[0], "1:1 square");
  assert.ok(h3Aspects("t2i").includes("16:9 landscape") && h3Aspects("t2i").includes("custom pixels"));
  assert.ok(!h3Aspects("t2i").includes("source image"));
  for (const m of ["i2i", "multi"]) assert.equal(h3Aspects(m)[0], "source image");
});

test("the nodes' own list wins when they are installed", () => {
  const { h3Aspects } = load((node) => [node]);
  assert.deepEqual([h3Aspects("t2i"), h3Aspects("multi")], [["H3StudioGenerate"], ["H3StudioEdit"]]);
});

test("Video lists every H3 video checkpoint in the manifest and none of the image ones", () => {
  const { isH3VideoModelName } = load(() => []);
  const { files } = JSON.parse(fs.readFileSync(new URL("../wizard/models.json", import.meta.url), "utf8"));
  const video = Object.keys(files).filter((n) => files[n].subfolder === "diffusion_models" && isH3VideoModelName(n));
  assert.deepEqual(video, ["minimax_h3_fl2va_pruned_w6a8.safetensors", "minimax_h3_ref2va_pruned_w6a8.safetensors"]);
});
