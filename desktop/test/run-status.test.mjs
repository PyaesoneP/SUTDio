// A run's status stays right however ComfyUI's messages arrive: before its answer to /prompt, or
// not at all because the page was reloaded or ComfyUI restarted. These run the real code from static/app.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const source = app.slice(app.indexOf("async function generate()"), app.indexOf("function runStatus()"));

// A page and its ComfyUI. `onPost(send, id)` runs before /prompt is answered, so it can send messages early.
function page({ onPost = () => {}, batch = 1, comfy = {}, stored = {} } = {}) {
  const S = { mode: "t2i", runs: [], byId: {}, loras: [], lists: {}, guides: [], active: null, node: null, prog: null, sending: 0, early: [] };
  const logged = [], v = { batch, seed: 42, seedMode: "fixed", prompt: "a pebble", model: "m" }, el = { style: {} };
  let socket, n = 0;
  const env = {
    S, CID: "me", TOKEN: "t", location: { protocol: "http:", host: "x" }, WebSocket: class { constructor() { socket = this; } },
    val: (id) => v[id], setVal() {}, radio: () => null, check: () => [], build: () => ({ 1: { class_type: "KSampler" } }), snap: () => ({}), summary: () => "",
    mossImage: () => false, mossControl: () => null, showErr: (m) => { if (m) throw new Error(m); }, persistForm() {}, randSeed: () => 1, formatNodeErrors: String,
    post: async () => { const id = `run${++n}`; onPost((type, data = {}) => socket.onmessage({ data: JSON.stringify({ type, data: { prompt_id: id, ...data } }) }), id); return { prompt_id: id }; },
    api: async (p) => (p === "queue" ? { queue_running: [], queue_pending: [], ...comfy.queue } : { ...comfy.history }),
    load: (k, d) => stored[k] ?? d, save: (k, x) => { stored[k] = JSON.parse(JSON.stringify(x)); },
    fetch: async (url, o) => { logged.push(JSON.parse(o.body)); }, authed: (o) => o, loaderName: (o) => o.filename, kindOf: () => "image",
    toast() {}, renderGallery() {}, setRunbar() {}, $: () => el,
  };
  const api = new Function(...Object.keys(env), `${source}; connectWS(); return { generate, pollPending };`)(...Object.values(env));
  return { S, logged, stored, comfy, ...api, send: (type, data) => socket.onmessage({ data: JSON.stringify({ type, data }) }) };
}
const PICTURE = { images: [{ filename: "p.png", subfolder: "", type: "output" }] };
const DONE = { status: { completed: true, status_str: "success" }, outputs: { 9: PICTURE } };

test("a run that starts before /prompt is answered shows as running", async () => {
  const p = page({ onPost: (send) => { send("execution_start"); send("executing", { node: "1" }); } });
  await p.generate();
  assert.equal(p.S.runs[0].status, "running");
  assert.equal(p.S.active, "run1");
  assert.equal(p.S.node, "KSampler");
  assert.deepEqual(p.S.early, []);
});

test("a cached run that finishes before /prompt is answered keeps its picture and is logged once", async () => {
  const p = page({ onPost: (send) => { send("execution_start"); send("executed", { output: PICTURE }); send("execution_success"); } });
  await p.generate();
  assert.equal(p.S.runs[0].status, "done");
  assert.equal(p.S.runs[0].outputs[0].filename, "p.png");
  assert.equal(p.logged.length, 1);
});

test("in a batch, early messages reach only the run they are about", async () => {
  const p = page({ batch: 3, onPost: (send, id) => { if (id === "run2") send("execution_start"); } });
  await p.generate();
  assert.deepEqual(p.S.runs.map((r) => [r.id, r.status]), [["run3", "queued"], ["run2", "running"], ["run1", "queued"]]);
});

test("messages about other jobs are not kept once nothing is being queued", async () => {
  const p = page();
  p.send("progress", { prompt_id: "expand", value: 1, max: 2 });
  assert.deepEqual(p.S.early, []);
});

test("after a reload the run is found in ComfyUI's queue, then in its history", async () => {
  const p = page(), run = (id) => ({ id, status: "queued", outputs: [], t0: Date.now() });
  p.S.runs = [run("a"), run("b")];
  p.comfy.queue = { queue_running: [[0, "a"]], queue_pending: [[1, "b"]] };
  await p.pollPending();
  assert.deepEqual(p.S.runs.map((r) => r.status), ["running", "queued"]);
  p.comfy.queue = { queue_running: [[1, "b"]] }; p.comfy.history = { a: DONE };
  await p.pollPending();
  assert.deepEqual(p.S.runs.map((r) => r.status), ["done", "running"]);
  assert.equal(p.S.runs[0].outputs.length, 1);
});

test("a run that ComfyUI lost in a restart ends with a reason", async () => {
  const p = page();
  await p.generate();
  await p.pollPending();
  assert.equal(p.S.runs[0].status, "error");
  assert.match(p.S.runs[0].error, /no longer has this run/);
  assert.equal(p.logged[0].seconds, null);     // nobody knows when it ended
});

test("a run that is open in two tabs is logged once", async () => {
  const stored = {}, a = page({ stored }), b = page({ stored });
  await a.generate();
  b.S.runs = structuredClone(a.S.runs);
  a.send("execution_success", { prompt_id: "run1" });
  b.comfy.history = { run1: DONE };
  await b.pollPending();
  assert.equal(b.S.runs[0].status, "done");
  assert.equal(a.logged.length + b.logged.length, 1);
});

test("polling goes on while the websocket is open", () => assert.match(app, /setInterval\(pollPending, 3000\)/));
