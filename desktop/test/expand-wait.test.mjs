// Expand waits for its text with a limit that counts only while ComfyUI works on it, stops its
// own job when the limit passes, and logs each run in the AI-use record.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(HERE, "..", "..", "static", "app.js"), "utf8");
const waitSource = app.slice(app.indexOf("const EXPAND_RUN_MS"), app.indexOf("async function expandPrompt"));

// A fake ComfyUI: `script` gives, poll by poll, where the job is: "pending", "running", "done" or "gone".
function comfy(script) {
  let poll = 0;
  const posted = [];
  const where = () => script[Math.min(poll, script.length - 1)];
  const api = async (p) => {
    if (p.startsWith("history/")) {
      const id = p.slice(8);
      return where() === "done" ? { [id]: { status: { completed: true }, outputs: { 9: { text: ["a fuller prompt"] } } } } : {};
    }
    if (p === "queue") {
      const at = where(); poll++;
      return { queue_running: at === "running" ? [[0, "job"]] : [], queue_pending: at === "pending" ? [[1, "job"]] : [] };
    }
    throw new Error("unexpected " + p);
  };
  const post = async (p, body) => { posted.push([p, body]); return {}; };
  const waitForText = new Function("api", "post", `${waitSource}; return waitForText;`)(api, post);
  return { waitForText, posted };
}

test("time spent queued behind other runs does not count", async () => {
  const { waitForText, posted } = comfy(["pending", "pending", "pending", "pending", "running", "done"]);
  assert.equal(await waitForText("job", 1200), "a fuller prompt");   // about 2 s queued, past the limit, is fine
  assert.deepEqual(posted, []);
});

test("a job that runs past the limit is stopped, and only that job", { timeout: 10000 }, async () => {
  const { waitForText, posted } = comfy(["running"]);
  await assert.rejects(waitForText("job", 800), /gave no answer within/);
  assert.deepEqual(posted, [["interrupt", { prompt_id: "job" }]]);
});

test("a job removed from the queue ends the wait", async () => {
  const { waitForText } = comfy(["pending", "gone"]);
  await assert.rejects(waitForText("job", 60000), /Removed from the queue/);
});

test("the limit is generous enough for a 7.3 GB model on a pilot machine", () => {
  const limit = new Function(`${waitSource}; return EXPAND_RUN_MS;`)();
  assert.ok(limit >= 5 * 60 * 1000, String(limit));
});

const keys = (body) => new Set([...body.matchAll(/(?:^|,)\s*(\w+)\s*(?=[:,]|$)/g)].map((m) => m[1]));
const between = (from, to) => { const i = app.indexOf(from); return app.slice(i, app.indexOf(to, i) + to.length); };

test("Expand writes the same kind of record as an image run", () => {
  const image = keys(between("prompt_id: run.id", "graph: run.graph"));
  const expand = keys(between("prompt_id: id, status", "outputs: [], seconds: ((Date.now() - t0) / 1000).toFixed(1), graph"));
  assert.ok(image.has("status") && image.has("graph"), [...image].join());
  for (const k of expand) assert.ok(image.has(k), `Expand logs ${k}, which image runs do not`);
  const body = app.slice(app.indexOf("async function expandPrompt"), app.indexOf("function initMossPanels"));
  assert.match(body, /record\('done'\)/);
  assert.match(body, /record\('error', e\.message\)/);
});
