// Prompt builder checks run the real writers on drafts, for both model families.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const app = fs.readFileSync(path.join(ROOT, "static", "app.js"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "static", "index.html"), "utf8");
const source = app.slice(app.indexOf("const BLD_TYPES"), app.indexOf("function renderBuilder"));

function builder(family, mode, draft = {}, pictures = mode === "multi" ? 2 : 1) {
  const S = { mode, bld: {}, lists: { i2i: Array(pictures).fill({}), multi: Array(pictures).fill({}) } };
  const api = new Function("S", "flux2Klein4B", "mossImage", "IMG_MODES", "MOSS_NEGATIVE", `${source}
    return { assemblePrompt, mossNegative, bldBlank, bldVariant, bldExamples, bldConflict, bldMissingPicture };`)(
    S, () => family === "flux2", () => family === "moss", ["t2i", "i2i", "multi"], "worst quality");
  S.bld[mode] = { ...api.bldBlank(api.bldVariant()), ...draft };
  return { ...api, draft: S.bld[mode], write: () => api.assemblePrompt(), S };
}
const write = (...args) => builder(...args).write();

const SCENE = { type: "photo", subject: "a potter shaping a bowl", layout: "a medium shot", light: "soft window light",
  exclude: "watermarks", noText: true };

test("the same text-to-image draft is written for each model", () => {
  assert.equal(write("h3", "t2i", SCENE),
    "A naturalistic photograph of a potter shaping a bowl. A medium shot. No lettering or text appears. Soft window light. No watermarks appear.");
  // FLUX.2: subject first, style last, and no negatives, which it does not support.
  assert.equal(write("flux2", "t2i", SCENE),
    "A potter shaping a bowl. A medium shot. Soft window light. Style: naturalistic photograph.");
});

test("FLUX.2 keeps the opening for designed formats and quotes lettering", () => {
  assert.equal(write("flux2", "t2i", { type: "poster", subject: "a paper crane", texts: [{ text: "OPEN HOUSE", where: "across the bottom" }] }),
    'A poster design: a paper crane. The text "OPEN HOUSE" appears across the bottom.');
  assert.equal(write("flux2", "t2i", { type: "free", subject: "just this" }), "Just this.");
  assert.equal(write("flux2", "t2i"), "");
});

test("the same edit draft becomes finished state for H3 and an instruction for FLUX.2", () => {
  const draft = { subs: [{ what: "the red cup", rel: "partial", detail: "from red to blue" }] };
  assert.equal(write("h3", "i2i", draft),
    "The red cup in <Picture 1> is <Subject 1>. <Subject 1> is partially preserved; from red to blue.");
  assert.equal(write("flux2", "i2i", draft), "Change the red cup in image 1 from red to blue.");
});

test("FLUX.2 gives every picture its role, with the instruction first and what stays last", () => {
  assert.equal(write("flux2", "multi", {
    instruction: "place the lamp from image 2 on the table in image 1",
    subs: [{ what: "wall", rel: "full", detail: "" }, { what: "vase", rel: "transfer", detail: "its green glaze, applied to the lamp" }],
    adds: [{ what: "a small cat", where: "on the bench", size: "about as tall as the lamp", blend: "soft contact shadows" }],
    texts: [{ text: "HELLO", where: "on the wall" }],
    changes: "the framing remains the same",
  }), "Place the lamp from image 2 on the table in image 1. From the vase in image 2, take the exact green glaze, applied to the lamp. "
    + "Add a small cat, on the bench. The small cat appears at true scale for the scene, about as tall as the lamp. "
    + "The small cat takes the scene\u2019s own light: soft contact shadows. "
    + 'Add the text "HELLO" on the wall. The framing remains the same. Keep the wall in image 1 exactly the same.');
});

test("a draft started under H3 loses its tags under FLUX.2", () => {
  const text = write("flux2", "multi", {
    target: "shows <Subject 1> in blue",
    subs: [{ what: "coat in <Picture 1>", rel: "partial", detail: "takes the colour of <Subject 2>" }, { what: "vase", rel: "weak", detail: "" }],
    changes: "the light of <Picture 1> stays",
  });
  assert.equal(text, "Change the coat in image 1: takes the colour of the vase in image 2. "
    + "Use the vase in image 2 as loose inspiration for the overall style and mood. The light of image 1 stays.");
});

test("cards for pictures that were removed are not written", () => {
  const subs = [{ what: "cup", rel: "full" }, { what: "vase", rel: "full" }];
  assert.equal(write("flux2", "multi", { subs }, 1), "Keep the cup in image 1 exactly the same.");
});

test("every example writes a clean prompt and only asks for pictures the mode can hold", () => {
  for (const family of ["h3", "flux2", "moss"]) for (const mode of ["t2i", "i2i", "multi"]) {
    const { bldExamples } = builder(family, mode);
    const list = bldExamples();
    assert.ok(list.length, `${family} ${mode}`);
    for (const example of list) {
      const b = builder(family, mode, example), text = b.write();
      assert.ok(text.length > 20, example.label);
      assert.doesNotMatch(text, /undefined|null|\.\.|  /, example.label);
      if (family !== "h3") {
        assert.doesNotMatch(text, /[<>]|target image/i, example.label);
        if (mode === "i2i") assert.doesNotMatch(text, /image 2/, example.label);
        if (mode !== "t2i") assert.equal(b.bldConflict(b.draft), null, example.label);
      }
    }
  }
});

test("the builder notices a prompt that names a picture which is not added", () => {
  const missing = (family, mode, draft, pictures) => {
    const b = builder(family, mode, draft, pictures);
    return b.bldMissingPicture(b.write());
  };
  const lamp = builder("flux2", "multi").bldExamples().find((x) => x.label.startsWith("Lamp"));
  assert.deepEqual(missing("flux2", "multi", lamp, 1), { top: 2, have: 1 });
  assert.deepEqual(missing("flux2", "multi", lamp, 0), { top: 2, have: 0 });
  assert.equal(missing("flux2", "multi", lamp, 2), null);
  assert.deepEqual(missing("flux2", "i2i", { instruction: "Use the light of image 2" }, 1), { top: 2, have: 1 });
  assert.equal(missing("flux2", "i2i", { instruction: "Make it winter" }, 1), null);
  assert.equal(missing("h3", "multi", { target: "shows image 2" }, 1), null);
});

test("the conflict warning reads the instruction under FLUX.2", () => {
  const draft = { instruction: "Change the season to winter", changes: "everything outside the edited area stays as it is" };
  const snowy = { ...draft, instruction: "Make it snow" };
  const { bldConflict } = builder("flux2", "i2i");
  assert.equal(bldConflict(snowy).word, "snow");
  assert.equal(builder("h3", "i2i").bldConflict(snowy), null);
});

test("each model-specific part of the sheet names a known family", () => {
  const families = [...html.matchAll(/data-family="([^"]*)"/g)].flatMap((m) => m[1].split(" "));
  assert.deepEqual([...new Set(families)].sort(), ["flux2", "h3", "moss"]);
  for (const name of ["flux2", "moss"]) assert.ok(fs.existsSync(path.join(ROOT, "docs", `prompt-notes-${name}.md`)));
});

test("MOSS-Image captions the finished picture and leaves things out through the negative prompt", () => {
  const b = builder("moss", "t2i", { ...SCENE, exclude: "watermarks or frames" });
  assert.equal(b.write(), "A naturalistic photograph of a potter shaping a bowl. A medium shot. Soft window light.");
  assert.equal(b.mossNegative(b.draft), "worst quality, text, lettering, watermarks, frames");
  assert.equal(b.mossNegative({}), "worst quality");
});

test("MOSS-Image edits use the wording its adapter was trained on", () => {
  const red = { what: "the red cup", rel: "partial", detail: "from red to blue" };
  assert.equal(write("moss", "i2i", { subs: [red] }), "Change only the red cup from red to blue. Keep everything else unchanged.");
  assert.equal(write("moss", "i2i", { subs: [red], changes: "the table and framing remain the same" }),
    "Change only the red cup from red to blue. The table and framing remain the same.");
  // Two changes are not "only" one, and several pictures keep their numbers.
  assert.equal(write("moss", "multi", { subs: [red, { what: "vase", rel: "partial", detail: "to green" }] }),
    "Change the red cup in image 1 from red to blue. Change the vase in image 2: to green.".replace(": to", " to"));
});
