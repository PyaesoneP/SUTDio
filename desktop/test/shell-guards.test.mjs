// The window's guards: where it may navigate, which pages may drive setup or retry the server,
// and which half of the bridge each page is given.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DIR = path.dirname(fileURLToPath(new URL("../main.js", import.meta.url)));
const main = fs.readFileSync(path.join(DIR, "main.js"), "utf8");
const between = (from, to) => main.slice(main.indexOf(from), main.indexOf(to));
const origin = () => "http://127.0.0.1:8190";

test("the window stays on the app's exact origin", () => {
  const src = between("function sameOrigin(url)", "function openExternal(url)");
  const sameOrigin = new Function("origin", `${src}; return sameOrigin;`)(origin);
  for (const url of [`${origin()}/`, `${origin()}/docs/usage.md`, `${origin()}/?a=1#b`]) assert.equal(sameOrigin(url), true, url);
  for (const url of ["http://127.0.0.1:8190@evil.example/", "http://127.0.0.1:81900/", "http://127.0.0.1:8191/",
                     "http://localhost:8190/", "https://127.0.0.1:8190/", "file:///etc/passwd", "javascript:alert(1)", "not a url"]) {
    assert.equal(sameOrigin(url), false, url);
  }
  assert.match(main, /on\("will-navigate", stayInApp\)/);
  assert.match(main, /on\("will-redirect", stayInApp\)/);
});

test("only the shell's own three pages, as the top frame, may drive setup or retry", () => {
  const src = between("const SHELL_PAGES", "// Only the app's own page may manage models");
  const contents = {};
  const make = (platform) => new Function("win", "path", "fileURLToPath", "ON_WINDOWS", "__dirname", `${src}; return fromShellPage;`)(
    { webContents: contents }, path, fileURLToPath, platform === "win32", DIR);
  const fromShellPage = make(process.platform);
  const call = (url, more = {}) => fromShellPage({ sender: contents, senderFrame: { url, parent: null }, ...more });
  for (const page of ["wait.html", "error.html", "wizard.html"]) {
    assert.equal(call(pathToFileURL(path.join(DIR, page)).href + "?port=8190"), true, page);
  }
  for (const url of [pathToFileURL(path.join(DIR, "..", "evil", "wizard.html")).href, "file:///tmp/wizard.html",
                     pathToFileURL(path.join(DIR, "preload.js")).href, `${origin()}/`, `${origin()}/wizard.html`]) {
    assert.equal(call(url), false, url);
  }
  const wizard = pathToFileURL(path.join(DIR, "wizard.html")).href;
  assert.equal(call(wizard, { senderFrame: { url: wizard, parent: {} } }), false, "a frame inside the page");
  assert.equal(call(wizard, { sender: {} }), false, "another window");
  assert.equal(call(wizard, { senderFrame: null }), false, "a page that is gone");
  assert.match(main, /ipcMain\.on\("retry", \(e\) => \{\r?\n\s+if \(!fromShellPage\(e\)\) return;/);
  assert.match(main, /ipcMain\.on\("open-setup", \(e\) => \{ if \(fromShellPage\(e\)\)/);
});

test("each page gets only its own half of the bridge", () => {
  const preload = fs.readFileSync(path.join(DIR, "preload.js"), "utf8");
  const exposed = (href, argv = ["electron", "--sutdio-port=8190"]) => {
    let api = null;
    const electron = { contextBridge: { exposeInMainWorld: (_k, v) => { api = v; } }, ipcRenderer: {} };
    new Function("require", "location", "process", preload)(() => electron, new URL(href), { argv });
    return api && Object.keys(api).sort();
  };
  const shell = ["onWizard", "openSetup", "retry", "wizard"];
  const app = ["models", "onModels", "onModelsChanged", "onShowModels"];
  assert.deepEqual(exposed(pathToFileURL(path.join(DIR, "wizard.html")).href), shell);
  assert.deepEqual(exposed(pathToFileURL(path.join(DIR, "error.html")).href), shell);
  assert.deepEqual(exposed(`${origin()}/`), app);
  for (const href of [`${origin()}/comfy/extensions/x.html`, "https://evil.example/", "http://evil.example/",
                      "file:///tmp/notes.html", "http://127.0.0.1:8188/", "http://127.0.0.1:9999/"]) {
    assert.equal(exposed(href), null, href);
  }
  assert.equal(exposed(`${origin()}/`, ["electron"]), null, "no port passed: no app bridge");
  assert.match(main, /additionalArguments: \[`--sutdio-port=\$\{port\}`\]/);
});
