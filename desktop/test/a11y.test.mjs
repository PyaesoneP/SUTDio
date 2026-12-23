// Contrast of the app's own palette, and where Tab goes inside an open dialog.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { AA, BLOCKS, blockTokens, contrast } from "../../site/scripts/tokens.mjs";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const css = read("../../static/style.css");
const app = read("../../static/app.js");
const site = read("../../site/styles.css");

const PAIRS = [
  ["--ink", "--bg"], ["--ink", "--surface"], ["--dim", "--bg"], ["--dim", "--surface"],
  ["--link", "--bg"], ["--link", "--surface"], ["--accent-ink", "--btn"], ["--accent-ink", "--btn-hi"],
  ["--accent-ink", "--err-btn"],
];

for (const block of BLOCKS) {
  test(`text meets WCAG AA in ${block}`, () => {
    const t = blockTokens(css, block);
    for (const [fg, bg] of PAIRS) {
      const ratio = contrast(t[fg], t[bg]);
      assert.ok(ratio >= AA, `${fg} on ${bg} is ${ratio.toFixed(2)}:1`);
    }
  });
  test(`link and button colors match the website in ${block}`, () => {
    const a = blockTokens(css, block), b = blockTokens(site, block);
    for (const name of ["--link", "--btn", "--btn-hi"]) assert.equal(a[name], b[name], name);
  });
}

test("no rule puts white text on the plain accent", () => {
  const bad = css.split("}").filter((r) => /background(-color)?:[^;]*var\(--accent\)\s*;/.test(r) && /[^-]color:\s*var\(--accent-ink\)/.test(r));
  assert.deepEqual(bad, []);
});

test("Tab wraps at the edges of a dialog and is left alone in the middle", () => {
  const src = app.slice(app.indexOf("function trapTarget"), app.indexOf("function trapTab"));
  const trapTarget = new Function(`${src}; return trapTarget;`)();
  const items = ["a", "b", "c"];
  assert.equal(trapTarget(items, "c", false), "a");
  assert.equal(trapTarget(items, "a", true), "c");
  assert.equal(trapTarget(items, "b", false), null);
  assert.equal(trapTarget(items, "outside", false), "a");
  assert.equal(trapTarget(items, "outside", true), "c");
  assert.equal(trapTarget([], "a", false), null);
});
