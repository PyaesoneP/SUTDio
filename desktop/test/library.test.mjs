// The model manager: what it finds in a models folder, and above all what it will not delete.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const L = require("../wizard/library.js");
const { Wizard } = require("../wizard/index.js");
const GIB = 1024 ** 3;

// Set A uses model "a" and VAE "v"; set B uses "b" and the same "v"; set T is the text model "t" alone.
const BODY = Object.fromEntries(["a", "b", "v", "t"].map((k, i) => [`${k}.safetensors`, Buffer.from(k.repeat(2000 + i))]));
const DIRS = { a: "diffusion_models", b: "diffusion_models", v: "vae", t: "text_encoders" };
const manifest = {
  cautions: { slow: "It may be slow." },
  files: Object.fromEntries(Object.entries(BODY).map(([name, b]) => [name, {
    url: `https://huggingface.co/Comfy-Org/x/resolve/${"0".repeat(40)}/${DIRS[name[0]]}/${name}`,
    sha256: crypto.createHash("sha256").update(b).digest("hex"), size: b.length, subfolder: DIRS[name[0]] }])),
  models: Object.fromEntries([["A", ["a", "v"], [{ vram: 7.5, ram: 0, caution: "slow" }]], ["B", ["b", "v"], [{ vram: 22, ram: 0 }]], ["T", ["t"]]]
    .map(([id, f, needs]) => [id, { label: `Model ${id}`, license: "x", licenseUrl: "https://huggingface.co/x", files: f.map((k) => `${k}.safetensors`), needs }])),
};

function setup({ files = [], comfy = {}, fetchImpl } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-library-"));
  const root = path.join(home, "app"), source = path.join(root, "ComfyUI"), models = path.join(source, "models");
  fs.mkdirSync(models, { recursive: true });
  fs.writeFileSync(path.join(source, "main.py"), "");
  const at = (k) => path.join(models, DIRS[k], `${k}.safetensors`);
  const put = (k, body = BODY[`${k}.safetensors`], file = at(k)) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  files.forEach((k) => put(k));
  const wizard = new Wizard({ stateDir: path.join(home, "state"), root });
  wizard.state.hardware = { tier: "vram8", vramMb: 12282, ramBytes: 16 * GIB, gpu: "Test GPU" };
  const events = [], log = [];
  const library = new L.Library({ wizard, comfyDir: () => root, manifest, retryMs: 50, emit: (e, x) => events.push([e, x]),
    comfy: { busy: async () => false, release: async () => { log.push("release"); }, ...comfy },
    fetchImpl: fetchImpl || (async (url) => new Response(BODY[url.split("/").at(-1)], { status: 200 })) });
  return { home, root, models, at, put, wizard, library, events, log, set: (id) => library.set(id) };
}
const link = (t, target, file) => {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.symlinkSync(target, file); return true; } catch { t.skip("no permission to make links here"); return false; }
};

test("a set is complete when its files are there, and shared files are named", () => {
  const { set, library } = setup({ files: ["a", "v"] });
  assert.equal(set("A").complete, true);
  assert.equal(set("B").complete, false);
  assert.equal(set("B").remaining, BODY["b.safetensors"].length); // the VAE counts already
  assert.equal(set("B").frees, 0);                                 // so there is nothing of its own to delete
  assert.equal(set("A").frees, BODY["a.safetensors"].length + BODY["v.safetensors"].length);
  assert.equal(set("A").advice, "It may be slow.");
  assert.match(set("B").advice, /more memory/);
  assert.equal(set("T").advice, "");                               // no requirement recorded, so no claim
  assert.equal(library.view().job, null);
});

test("deleting a model keeps the files another installed model uses", async () => {
  const { at, library, set, events, log } = setup({ files: ["a", "b", "v"] });
  const q = L.deleteQuestion(set("A"), library.view().dir);
  assert.match(q.detail, /a\.safetensors/);
  assert.ok(q.detail.includes(`Folder: ${library.view().dir}`));
  assert.match(q.detail, /v\.safetensors stays, because Model B uses it/);
  await library.remove("A");
  assert.deepEqual([fs.existsSync(at("a")), fs.existsSync(at("b")), fs.existsSync(at("v"))], [false, true, true]);
  assert.deepEqual(log, ["release"]);
  assert.ok(events.some(([e]) => e === "changed"));
  await library.remove("B");
  assert.equal(fs.existsSync(at("v")), false);
});

test("the question says when a partly downloaded model would lose a file", () => {
  const { set } = setup({ files: ["a", "v"] });
  assert.deepEqual(set("A").deletes.map((d) => d.partOf), [[], []]); // Model B has nothing but the shared VAE
  const manifestB = { ...manifest, files: { ...manifest.files }, models: { ...manifest.models,
    C: { ...manifest.models.B, label: "Model C", files: ["b.safetensors", "v.safetensors", "t.safetensors"] } } };
  const s = setup({ files: ["a", "v", "b"] });
  fs.rmSync(s.at("a"));
  s.library.manifest = manifestB; // B is complete, C lacks only "t", A only "a"
  fs.mkdirSync(path.dirname(s.at("t")), { recursive: true });
  const [c] = s.library.view().sets.filter((x) => x.id === "B");
  assert.match(L.deleteQuestion(c, "x").detail, /v\.safetensors is also part of Model C, which is partly on this computer/);
});

test("links, files in other folders and different files are never deleted", async (t) => {
  const { home, at, put, library, set, models } = setup({ files: ["b"] });
  const mine = path.join(home, "mine", "a.safetensors");
  put("a", undefined, mine);
  if (!link(t, mine, at("a"))) return;
  put("v", "my own different VAE");
  assert.deepEqual(set("A").files.map((f) => f.state), ["own", "different"]);
  await library.remove("A");
  assert.ok(fs.existsSync(mine) && fs.lstatSync(at("a")).isSymbolicLink());
  assert.equal(fs.readFileSync(at("v"), "utf8"), "my own different VAE");
  // a linked folder: the files inside live somewhere else too
  fs.mkdirSync(path.join(home, "texts"));
  put("t", undefined, path.join(home, "texts", "t.safetensors"));
  fs.symlinkSync(path.join(home, "texts"), path.join(models, "text_encoders"));
  assert.equal(set("T").files[0].state, "own");
  await library.remove("T");
  assert.ok(fs.existsSync(path.join(home, "texts", "t.safetensors")));
});

test("a download never overwrites a different file or a link whose drive is away", async (t) => {
  const { at, put, library, home } = setup();
  put("v", "my own different VAE");
  await library.download("A");
  assert.match(library.error.message, /different file named v\.safetensors/);
  assert.equal(fs.readFileSync(at("v"), "utf8"), "my own different VAE");
  assert.equal(fs.existsSync(at("a")), false); // nothing was fetched first
  if (!link(t, path.join(home, "unplugged", "t.safetensors"), at("t"))) return;
  await library.download("T");
  assert.match(library.error.message, /connect that drive/);
  assert.ok(fs.lstatSync(at("t")).isSymbolicLink());
});

test("a file setup recognized in the student's own folder stays", async () => {
  const { home, put, wizard, library, set } = setup({ files: ["v"] });
  const mine = path.join(home, "mine", "renamed.safetensors");
  put("a", undefined, mine);
  wizard.state.files["a.safetensors"] = { status: "done", path: mine };
  assert.equal(set("A").complete, true);
  assert.deepEqual(set("A").deletes.map((d) => d.name), ["v.safetensors"]);
  await library.remove("A");
  assert.ok(fs.existsSync(mine));
});

test("download fetches what is missing, reports progress and records it", async () => {
  const asked = [];
  const { at, library, wizard, set, events } = setup({ files: ["v"], fetchImpl: async (url) => {
    asked.push(url.split("/").at(-1));
    return new Response(BODY[asked.at(-1)], { status: 200 });
  } });
  await library.download("A");
  assert.equal(library.error, null);
  assert.deepEqual(asked, ["a.safetensors"]);
  assert.deepEqual(fs.readFileSync(at("a")), BODY["a.safetensors"]);
  assert.equal(set("A").complete, true);
  assert.equal(wizard.state.files["a.safetensors"].status, "done");
  assert.ok(events.some(([e, x]) => e === "progress" && x.id === "A" && x.done === x.total));
  await library.remove("A");
  assert.equal(wizard.state.files["a.safetensors"], undefined);
});

test("a paused download can be resumed or its leftovers deleted", async () => {
  let pause;
  const { at, library, set } = setup({ files: ["v"], fetchImpl: async (_url, { signal }) => {
    const body = new ReadableStream({ start(c) {
      c.enqueue(BODY["a.safetensors"].subarray(0, 500));
      signal.addEventListener("abort", () => c.error(new Error("aborted")));
      setTimeout(() => pause(), 20);
    } });
    return new Response(body, { status: 200 });
  } });
  pause = () => library.cancel();
  await library.download("A");
  assert.equal(library.error, null);
  assert.equal(set("A").files[0].part, 500);
  assert.equal(set("A").remaining, BODY["a.safetensors"].length - 500);
  await library.remove("A");
  assert.equal(fs.existsSync(`${at("a")}.part`), false);
});

test("nothing is deleted while ComfyUI works, while setup runs, or while the file is in use", async (t) => {
  const busy = setup({ files: ["t"], comfy: { busy: async () => true } });
  await busy.library.remove("T");
  assert.match(busy.library.error.message, /Wait for the queue/);
  assert.ok(fs.existsSync(busy.at("t")));

  const s = setup({ files: ["t"] });
  await s.wizard.guard(async () => { await s.library.remove("T"); assert.equal(s.library.view().setupBusy, true); });
  assert.ok(fs.existsSync(s.at("t")));

  const real = fs.unlinkSync;
  let tries = 0;
  t.mock.method(fs, "unlinkSync", (f) => { if (tries++ < 1) throw Object.assign(new Error("busy"), { code: "EBUSY" }); return real(f); });
  s.library.retryMs = 2000;
  await s.library.remove("T"); // let go on the second try
  assert.equal(fs.existsSync(s.at("t")), false);
  s.put("t");
  s.library.retryMs = 0;
  tries = -100;
  await s.library.remove("T");
  assert.match(s.library.error.message, /t\.safetensors is in use.*Stop ComfyUI/);
  assert.ok(fs.existsSync(s.at("t")));
});

test("the models folder follows the ComfyUI layouts Start ComfyUI knows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-layout-"));
  assert.equal(L.sourceDir(dir), null);
  assert.equal(L.sourceDir(null), null);
  fs.mkdirSync(path.join(dir, "repo"));
  fs.writeFileSync(path.join(dir, "repo", "main.py"), "");
  assert.equal(L.sourceDir(dir), path.join(dir, "repo"));
  const { library } = setup();
  library.comfyDir = () => path.join(dir, "nowhere");
  assert.deepEqual(library.view().sets, []);
});

test("setup's own choices do not change with the sets only the manager offers", () => {
  const M = require("../wizard/models.js");
  for (const tier of ["vram24", "vram16", "vram8", "vram4"]) {
    const r = M.recommend(tier, { ramBytes: 64 * GIB });
    for (const c of [r.primary, ...r.alternatives].filter(Boolean)) assert.notEqual(M.MANIFEST.models[c.id].setup, false);
  }
});

test("only the app's page can change models, and setup stays with the shell's own pages", () => {
  const main = fs.readFileSync(new URL("../main.js", import.meta.url), "utf8");
  assert.match(main, /ipcMain\.handle\("models", \(e, action, arg\) => \(library && fromApp\(e\) \? modelsAction/);
  assert.match(main, /ipcMain\.handle\("wizard", \(e, action, arg\) => \(fromShellPage\(e\) \? wizardAction/);
  const src = main.slice(main.indexOf("function fromApp(e)"), main.indexOf("async function pickFolder"));
  const app = {}, origin = () => "http://127.0.0.1:8190";
  const fromApp = new Function("win", "origin", `${src}; return fromApp;`)({ webContents: app }, origin);
  const call = (url, more = {}) => fromApp({ sender: app, senderFrame: { url, parent: null }, ...more });
  assert.equal(call(`${origin()}/`), true);
  assert.equal(call(`${origin()}/#x`), true);
  for (const url of [`${origin()}/comfy/`, `${origin()}/comfy/extensions/a.html`, "http://127.0.0.1:8188/", "http://127.0.0.1:8191/", "file:///wait.html"]) {
    assert.equal(call(url), false, url);
  }
  assert.equal(call(`${origin()}/`, { senderFrame: { url: `${origin()}/`, parent: {} } }), false, "a frame inside the page");
  assert.equal(call(`${origin()}/`, { sender: {} }), false, "another window");
  assert.equal(call(`${origin()}/`, { senderFrame: null }), false, "a page that is gone");
});

test("with two ComfyUI copies the manager uses the one Start ComfyUI runs", () => {
  const make = (...files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sutdio-copies-"));
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), "");
    }
    return (platform) => { const d = L.sourceDir(dir, platform); return d && path.basename(d); };
  };
  const both = ["ComfyUI/main.py", "repo/main.py"];
  for (const [platform, py] of [["linux", "venv/bin/python"], ["darwin", "venv/bin/python"], ["win32", "venv/Scripts/python.exe"]]) {
    assert.equal(make(...both, py, `repo/${py}`)(platform), "ComfyUI", platform);
    assert.equal(make(...both, `repo/${py}`)(platform), "repo", platform); // the other copy has no Python, so it never starts
    assert.equal(make("repo/main.py", py)(platform), "repo", platform);
  }
  const portable = make(...both, "python_embeded/python.exe", "repo/venv/Scripts/python.exe");
  assert.equal(portable("win32"), "ComfyUI");
});

test("nothing is deleted when ComfyUI's queue cannot be checked", async () => {
  const { at, library } = setup({ files: ["t"], comfy: { busy: async () => { throw new Error("timed out"); } } });
  await library.remove("T");
  assert.match(library.error.message, /could not check whether ComfyUI is making something/);
  assert.ok(fs.existsSync(at("t")));
});

test("the queue check says idle only for an empty queue or nothing listening", async () => {
  const answer = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const busy = (f) => L.comfyClient.busy(f);
  assert.equal(await busy(answer({ queue_running: [], queue_pending: [] })), false);
  assert.equal(await busy(answer({ queue_running: [[1, "id"]], queue_pending: [] })), true);
  const refused = async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) }); };
  assert.equal(await busy(refused), false);                  // no ComfyUI running, so no file is open
  const timeout = async () => { throw new DOMException("timed out", "TimeoutError"); };
  await assert.rejects(busy(timeout));
  await assert.rejects(busy(answer({ error: "x" }, 500)));
  await assert.rejects(busy(answer({ hello: "another program" })));
  await assert.rejects(busy(async () => new Response("<html>not json</html>", { status: 200 })));
});

test("a linked models folder is the student's, and its files stay", async (t) => {
  const { home, root, library, set } = setup();
  const source = path.join(root, "ComfyUI");
  const away = path.join(home, "elsewhere");
  fs.mkdirSync(path.join(away, DIRS.t), { recursive: true });
  fs.writeFileSync(path.join(away, DIRS.t, "t.safetensors"), BODY["t.safetensors"]);
  fs.rmSync(path.join(source, "models"), { recursive: true });
  if (!link(t, away, path.join(source, "models"))) return;
  assert.equal(set("T").files[0].state, "own");
  assert.equal(set("T").frees, 0);
  await library.remove("T");
  assert.ok(fs.existsSync(path.join(away, DIRS.t, "t.safetensors")));
});

test("with a launch script and two copies, deleting is refused", async () => {
  const { root, at, library, put } = setup({ files: ["t"] });
  fs.mkdirSync(path.join(root, "repo"));
  fs.writeFileSync(path.join(root, "repo", "main.py"), "");
  fs.writeFileSync(path.join(root, process.platform === "win32" ? "launch.bat" : "launch.sh"), "");
  assert.equal(L.ambiguousSource(root), true);
  await library.remove("T");
  assert.match(library.error.message, /two ComfyUI copies/);
  assert.ok(fs.existsSync(at("t")));
  assert.equal(L.ambiguousSource(root, process.platform === "win32" ? "linux" : "win32"), false); // the other OS's script starts nothing here
});
