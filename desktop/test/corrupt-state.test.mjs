// Saved state of the wrong shape (a hand edit, an older format, a half-written file) gives
// defaults instead of stopping the app or the page from starting.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, "..", rel), "utf8");
const slice = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

const main = read("main.js");
const { readJsonObject, cleanBounds } = new Function("fs",
  `${slice(main, "function readJsonObject", "function readConfig")}
   ${slice(main, "const MIN_W", "function savedBounds")}
   return { readJsonObject, cleanBounds };`)(fs);

test("a config or window file that is not a JSON object reads as empty", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-cfg-"));
  const file = path.join(dir, "config.json");
  for (const text of ["null", "[]", "[1,2]", "42", '"text"', "true", "{", ""]) {
    fs.writeFileSync(file, text);
    assert.deepEqual(readJsonObject(file), {}, text);
  }
  fs.writeFileSync(file, '{"port": 8191}');
  assert.deepEqual(readJsonObject(file), { port: 8191 });
  assert.deepEqual(readJsonObject(path.join(dir, "missing.json")), {});
});

test("window placement keeps only sane sizes and a position on a screen", () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  assert.deepEqual(cleanBounds({ x: 100, y: 50, width: 1200, height: 800, maximized: true }, screens),
                   { x: 100, y: 50, width: 1200, height: 800, maximized: true });
  for (const raw of [{}, { width: "1200", height: 800 }, { width: 1200.5, height: 800 }, { width: 300, height: 200 },
                     { width: 1e9, height: 1e9 }, { width: null, height: null }, { maximized: "yes" }]) {
    const b = cleanBounds(raw, screens);
    assert.equal(b.width, undefined, JSON.stringify(raw));
    assert.equal(b.height, undefined, JSON.stringify(raw));
    assert.equal(b.maximized, false, JSON.stringify(raw));
  }
  // a monitor that has gone away: the spot is dropped, the size is kept
  assert.deepEqual(cleanBounds({ x: 2500, y: 100, width: 1200, height: 800 }, screens), { width: 1200, height: 800, maximized: false });
  assert.deepEqual(cleanBounds({ x: "10", y: 10, width: 1200, height: 800 }, screens), { width: 1200, height: 800, maximized: false });
  // a window partly on a second screen to the left stays where it was
  const two = [...screens, { x: -1280, y: 0, width: 1280, height: 984 }];
  assert.deepEqual(cleanBounds({ x: -600, y: 20, width: 1000, height: 700 }, two), { x: -600, y: 20, width: 1000, height: 700, maximized: false });
});

test("start-up survives the corrupt values main.js reads", () => {
  // the two readers now go through readJsonObject, and the property reads that threw on null are safe
  assert.match(main, /function readConfig\(\) \{\s*return readJsonObject\(configPath\(\)\);/);
  assert.match(main, /return cleanBounds\(readJsonObject\(boundsPath\(\)\)/);
});

const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
function storage(stored) {
  const localStorage = { getItem: (k) => (k in stored ? stored[k] : null) };
  const S = { lists: { i2i: [], multi: [], control: [], regions: [], first: [], last: [], refImg: [], refVid: [], refAud: [] } };
  const MODE_LBL = { t2i: "", i2i: "", multi: "", video: "" };
  return new Function("localStorage", "S", "MODE_LBL", `const LS = 'h3studio.';
    ${slice(app, "const shapeOf", "const save = ")}
    return { load, validRun, cleanLists, cleanSnap };`)(localStorage, S, MODE_LBL);
}
const RUN = { id: "a1", status: "done", mode: "t2i", prompt: "p", summary: "s", loras: ["x @1"], seed: 1,
              outputs: [{ filename: "a.png", subfolder: "", type: "output", kind: "image" }] };

test("the page reads stored values back only in the shape it saved", () => {
  const s = storage({ "h3studio.runs": "null", "h3studio.panes": "[]", "h3studio.mode": "7", "h3studio.theme": '{"a":1}',
                      "h3studio.bands": "not json", "h3studio.form.t2i": '"text"', "h3studio.assets": "[]", "h3studio.ok": '{"a":1}' });
  assert.deepEqual(s.load("runs", []), []);
  assert.deepEqual(s.load("panes", {}), {});
  assert.equal(s.load("mode", "t2i"), "t2i");
  assert.equal(s.load("theme", "system"), "system");
  assert.deepEqual(s.load("bands", {}), {});
  assert.equal(s.load("form.t2i", null), null);
  assert.equal(s.load("assets", null), null);
  assert.deepEqual(s.load("ok", null), { a: 1 });
  assert.equal(s.load("missing", "d"), "d");
});

test("stored runs the gallery cannot draw are dropped", () => {
  const { validRun } = storage({});
  assert.equal(validRun(RUN), true);
  assert.equal(validRun({ ...RUN, restore: { mode: "i2i", form: { v: {} }, lists: {} } }), true);
  for (const bad of [null, [], "run", { ...RUN, id: 1 }, { ...RUN, status: "weird" }, { ...RUN, mode: "toString" },
                     { ...RUN, mode: "constructor" }, { ...RUN, outputs: "a.png" }, { ...RUN, outputs: [{ filename: 3 }] },
                     { ...RUN, outputs: [null] }, { ...RUN, loras: "x" }, { ...RUN, prompt: 5 }, { ...RUN, summary: {} },
                     { ...RUN, restore: "x" }, { ...RUN, restore: { mode: "nope", form: {}, lists: {} } },
                     { ...RUN, restore: { mode: "t2i", form: {}, lists: [] } }]) {
    assert.equal(validRun(bad), false, JSON.stringify(bad));
  }
});

test("asset lists and form snapshots keep only what the page can use", () => {
  const { cleanLists, cleanSnap } = storage({});
  const a = { filename: "a.png", type: "input" };
  assert.deepEqual(cleanLists({ i2i: [a, null, { filename: 2 }], multi: "x", constructor: [a], nope: [a] }), { i2i: [a] });
  assert.deepEqual(cleanLists(null), {});
  assert.equal(cleanSnap(null), null);
  assert.equal(cleanSnap([]), null);
  assert.deepEqual(cleanSnap({ v: "x", loras: "y", layout: 3 }), { v: {}, loras: undefined, layout: [] });
  assert.deepEqual(cleanSnap({ v: { steps: 6 }, loras: [{ name: "l", strength: 1 }, null, { name: 2 }], layout: [{ x: 1 }, "b"] }),
                   { v: { steps: 6 }, loras: [{ name: "l", strength: 1 }], layout: [{ x: 1 }] });
});
