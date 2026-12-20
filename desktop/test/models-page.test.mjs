// The cards on the app's Models page, from the inventory the shell sends.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const line = (start) => app.slice(app.indexOf(start), app.indexOf("\n", app.indexOf(start)));
const src = app.slice(app.indexOf("const gb = b"), app.indexOf("function showModels("))
  + app.slice(app.indexOf("const modelsPct"), app.indexOf("// The sidebar keeps the progress"))
  + app.slice(app.indexOf("function modelCard("), app.indexOf("function renderModels("));
const card = (set, view = {}) => new Function("MV", "s", `${line("const esc = ")}\n${src}; return modelCard(s);`)(
  { job: null, error: null, setupBusy: false, ...view }, set);

const file = { name: "a.safetensors", size: 4e9, state: "missing", usedBy: [] };
const set = { id: "a", label: "Model A", note: "Note", license: "Apache-2.0", files: [file], bytes: 4e9, remaining: 4e9,
              complete: false, fits: true, advice: "", blocked: [], deletes: [], frees: 0 };
const here = { ...set, complete: true, remaining: 0, files: [{ ...file, state: "installed" }], deletes: [{}], frees: 4e9 };

test("a missing model offers Download, and an installed one offers Delete", () => {
  assert.match(card(set), /data-mact="download">Download 4\.0 GB</);
  assert.doesNotMatch(card(set), /data-mact="delete"/);
  assert.match(card(here), /data-mact="delete">Delete, free 4\.0 GB…</);
  assert.doesNotMatch(card(here), /data-mact="download"/);
});

test("nothing can be started while another job or setup runs, or without disk space", () => {
  const off = /data-mact="(download|delete)" disabled/;
  for (const view of [{ job: { id: "b", kind: "download" } }, { setupBusy: true }]) {
    assert.match(card(set, view), off);
    assert.match(card(here, view), off);
  }
  assert.match(card({ ...set, fits: false }), off);
});

test("a running download shows its progress and only Pause", () => {
  const html = card(set, { job: { id: "a", kind: "download", file: "a.safetensors", done: 1e9, total: 4e9 } });
  assert.match(html, /aria-valuenow="25"/);
  assert.match(html, /data-mact="cancel">Pause</);
  assert.doesNotMatch(html, /data-mact="(download|delete)"/);
});

test("text from the shell is escaped", () => {
  assert.doesNotMatch(card(set, { error: { id: "a", message: "<img src=x>" } }), /<img/);
});
