// The model manager behind the app's Models page: which model sets are on this computer, downloading
// one, and deleting one to free space. It works on the models folder of the ComfyUI the app
// uses. Downloads go through models.js, so the source allowlist, resume and checksum rules
// apply. Deleting only ever touches files models.json can fetch again, at the exact path and
// size a download would give them: links, files in other folders, and different files with
// the same name are the student's own and stay. Electron-free, tested in test/library.test.mjs.
"use strict";

const fs = require("fs");
const path = require("path");
const detect = require("./detect");
const models = require("./models");
const { COMFY_PORT } = require("./comfyui");

const IN_USE = new Set(["EBUSY", "EPERM", "EACCES"]); // Windows refuses to delete a file ComfyUI has open
const RETRY_MS = 10000;
const PROGRESS_MS = 200;

// The folder holding main.py and models/ for the ComfyUI that server.py's Start ComfyUI runs.
// Keep the order and the Python checks in step with comfy_launch() there: with two copies side
// by side, the other one's models folder is not what the app reads. A launch.sh or launch.bat may
// start any copy, which cannot be told from here, so it gets the same order. A copy without its
// Python still counts when there is nothing better: COMFY_PY users start it their own way.
function sourceDir(comfyDir, platform = process.platform) {
  if (!comfyDir) return null;
  const win = platform === "win32";
  const has = (...parts) => fs.existsSync(path.join(comfyDir, ...parts));
  const venv = (...dir) => has(...dir, "venv", ...(win ? ["Scripts", "python.exe"] : ["bin", "python"]));
  const copies = [
    { dir: "ComfyUI", runs: venv() || (win && has("python_embeded", "python.exe")) },
    { dir: "repo", runs: venv("repo") },
  ].filter((c) => has(c.dir, "main.py"));
  const pick = copies.find((c) => c.runs) || copies[0];
  return pick ? path.join(comfyDir, pick.dir) : null;
}

// Whether the copy sourceDir() picks may not be the one that runs: a launch.sh or launch.bat can
// start either of two copies, and that cannot be told from here. Viewing still works on the
// guess; deleting does not, since it would empty the folder of a copy the app may not use.
function ambiguousSource(comfyDir, platform = process.platform) {
  if (!comfyDir) return false;
  const has = (...parts) => fs.existsSync(path.join(comfyDir, ...parts));
  const launcher = has(platform === "win32" ? "launch.bat" : "launch.sh");
  return launcher && has("ComfyUI", "main.py") && has("repo", "main.py");
}

// Whether a link (or a Windows junction, which Node reports as one) sits anywhere between the
// models folder and the file, the models folder itself included: then the file lives somewhere
// else too, and is the student's.
function linkedPath(modelsDir, subfolder, name) {
  let at = modelsDir;
  for (const part of [...subfolder.split(/[\\/]/).filter(Boolean), name]) {
    try { if (fs.lstatSync(at).isSymbolicLink()) return true; } catch { return false; }
    at = path.join(at, part);
  }
  try { return fs.lstatSync(at).isSymbolicLink(); } catch { return false; }
}

// What is at a manifest file's place:
//   missing    nothing, or only a .part from a stopped download
//   installed  the file a download would put there: the only state that may be deleted
//   own        usable, but the student's: recognized in another folder, or reached by a link
//   offline    a link to a file that is not there now, e.g. on a drive that is not connected
//   different  another file with the same name
function fileState(f, modelsDir, known = {}) {
  const entry = known[f.name];
  if (entry && entry.path) {
    try { if (fs.statSync(entry.path).size === f.size) return "own"; } catch { /* moved away since */ }
  }
  const dest = path.join(modelsDir, f.subfolder, f.name);
  try { fs.lstatSync(dest); } catch { return "missing"; }
  let stat;
  try { stat = fs.statSync(dest); } catch { return "offline"; }
  if (!stat.isFile() || stat.size !== f.size) return "different";
  if (linkedPath(modelsDir, f.subfolder, f.name)) return "own";
  const inside = path.relative(fs.realpathSync.native(modelsDir), fs.realpathSync.native(dest));
  return inside.startsWith("..") || path.isAbsolute(inside) ? "own" : "installed";
}

const partBytes = (f, modelsDir) => {
  try { return fs.statSync(path.join(modelsDir, f.subfolder, f.name) + ".part").size; } catch { return 0; }
};

// Every set with its files, what is left to download and what deleting it would free. A file
// that another complete set uses is kept, so deleting one model never breaks another.
function inventory(modelsDir, known = {}, manifest = models.MANIFEST) {
  const usable = (s) => s === "installed" || s === "own";
  const sets = Object.entries(manifest.models).map(([id, m]) => {
    const files = models.setFiles(id, manifest).map((f) => ({
      name: f.name, subfolder: f.subfolder, size: f.size, state: fileState(f, modelsDir, known), part: partBytes(f, modelsDir),
    }));
    return { id, label: m.label, note: m.note || "", license: m.license, licenseUrl: m.licenseUrl, files,
             bytes: files.reduce((n, f) => n + f.size, 0), complete: files.every((f) => usable(f.state)) };
  });
  for (const s of sets) {
    for (const f of s.files) {
      f.usedBy = sets.filter((o) => o !== s && o.complete && o.files.some((x) => x.name === f.name)).map((o) => o.label);
    }
    const left = s.files.filter((f) => !usable(f.state));
    s.remaining = left.reduce((n, f) => n + f.size - Math.min(f.part, f.size), 0);
    s.blocked = left.filter((f) => f.state !== "missing").map((f) => ({ name: f.name, state: f.state }));
    s.deletes = s.files.filter((f) => !f.usedBy.length && (f.state === "installed" || f.part)).map((f) => ({
      name: f.name, bytes: (f.state === "installed" ? f.size : 0) + f.part,
      // a set missing only an add-on still works, so say when it would lose this file
      partOf: sets.filter((o) => o !== s && !o.complete && o.files.some((x) => x.name === f.name)
        && o.files.some((x) => x.name !== f.name && usable(x.state))).map((o) => o.label),
    }));
    s.frees = s.deletes.reduce((n, f) => n + f.bytes, 0);
    s.keeps = s.files.filter((f) => f.usedBy.length && f.state === "installed").map((f) => ({ name: f.name, usedBy: f.usedBy }));
  }
  return sets;
}

// The two things the manager asks ComfyUI: is it busy, and please let go of the model files.
// busy() answers false only when it knows: the queue is empty, or nothing listens on the port
// (connection refused), so no ComfyUI has the files open. Anything else (a timeout, an error
// page, an answer that is not ComfyUI's queue) throws, and nothing is deleted.
const comfyClient = {
  base: `http://127.0.0.1:${COMFY_PORT}`,
  async busy(fetchImpl = fetch) {
    let res;
    try {
      res = await fetchImpl(`${this.base}/queue`, { signal: AbortSignal.timeout(3000) });
    } catch (e) {
      if (e.cause && e.cause.code === "ECONNREFUSED") return false;
      throw e;
    }
    if (!res.ok) throw new Error(`ComfyUI answered ${res.status}`);
    const q = await res.json();
    if (!q || !Array.isArray(q.queue_running) || !Array.isArray(q.queue_pending)) throw new Error("not ComfyUI's queue");
    return Boolean(q.queue_running.length || q.queue_pending.length);
  },
  async release() {
    try {
      await fetch(`${this.base}/free`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(3000) });
    } catch { /* not running */ }
  },
};

class Library {
  // wizard: the setup driver, whose lock keeps setup and this from downloading at once.
  // comfyDir(): the folder the server was started with. emit(event, payload): to the page.
  constructor({ wizard, comfyDir, emit = () => {}, comfy = comfyClient, manifest = models.MANIFEST,
                detectHardware = detect.detect, fetchImpl, retryMs = RETRY_MS } = {}) {
    Object.assign(this, { wizard, comfyDir, emit, comfy, manifest, detectHardware, fetchImpl, retryMs });
    this.hardware = null;
    this.job = null;   // { id, kind, done, total } while downloading or deleting
    this.error = null; // { id, message } from the last job
  }

  source() {
    return sourceDir(this.comfyDir());
  }

  // Files setup recognized elsewhere count only for the ComfyUI setup installed: that is the
  // one whose extra_model_paths.yaml points at them.
  known() {
    return this.source() === this.wizard.p.comfy ? this.wizard.state.files : {};
  }

  advice(id) {
    const hw = this.wizard.state.hardware || this.hardware;
    const m = this.manifest.models[id];
    if (!hw || !m.needs) return "";
    const fit = models.runsOn(m, models.capacity(this.wizard.state.tierOverride || hw.tier, hw.ramBytes));
    if (!fit) return "This needs more memory than this computer has, so it will probably not run.";
    return fit.caution ? this.manifest.cautions[fit.caution] : "";
  }

  view() {
    const source = this.source();
    const hw = this.wizard.state.hardware || this.hardware;
    const free = source ? detect.freeBytes(source) : null;
    const dir = source && path.join(source, "models");
    return {
      dir, freeBytes: free, job: this.job, error: this.error,
      setupBusy: this.wizard.busy() && !this.job,
      hardware: hw ? detect.summary({ ...hw, freeBytes: free }) : null,
      sets: source ? inventory(dir, this.known(), this.manifest).map((s) => ({
        ...s, advice: this.advice(s.id), fits: free == null || free >= s.remaining + models.DISK_MARGIN,
      })) : [],
    };
  }

  update() {
    this.emit("view", this.view());
  }

  async open() {
    if (!this.wizard.state.hardware && !this.hardware) {
      this.hardware = await this.detectHardware({ target: this.source() || undefined });
      this.update();
    }
  }

  async run(id, kind, work) {
    if (this.wizard.busy() || !this.manifest.models[id]) return;
    await this.wizard.guard(async (signal) => {
      this.error = null;
      this.job = { id, kind };
      this.update();
      try {
        await work(signal);
      } catch (e) {
        if (e.code !== "cancelled") this.error = { id, message: e.message || String(e) };
      }
    });
    this.job = null; // after the guard, so the page never sees it finished but still locked
    this.update();
    this.emit("changed"); // ComfyUI lists the folder afresh when the app asks again
  }

  set(id) {
    return this.view().sets.find((s) => s.id === id);
  }

  download(id) {
    return this.run(id, "download", async (signal) => {
      const s = this.set(id);
      if (!s) throw new Error("No ComfyUI folder was found to put the model in. Run setup first.");
      if (s.blocked.length) throw new Error(blockedText(s.blocked[0]));
      if (!s.fits) throw new Error("There is not enough free disk space for this model.");
      const known = this.known();
      // Count what is here already first, so the bar ends at 100% whichever files were missing.
      const missing = s.files.filter((f) => f.state === "missing");
      let before = s.bytes - missing.reduce((n, f) => n + f.size, 0);
      const start = new Map(missing.map((f) => [f.name, (before += f.size) - f.size]));
      let last = 0;
      await models.downloadSet({
        p: { comfy: this.source() }, signal, fetchImpl: this.fetchImpl,
        // only setup's own ComfyUI keeps a record of its files in wizard.json
        state: known === this.wizard.state.files ? this.wizard.state : null,
        save: () => known === this.wizard.state.files && this.wizard.save(),
        onProgress: ({ file, done, size }) => {
          const now = Date.now();
          if (now - last < PROGRESS_MS && done < size) return;
          last = now;
          this.job = { id, kind: "download", file, done: start.get(file) + done, total: s.bytes, checking: done >= size };
          this.emit("progress", this.job);
        },
      }, id, this.manifest);
    });
  }

  remove(id) {
    return this.run(id, "delete", async () => {
      if (!this.source()) return;
      if (ambiguousSource(this.comfyDir())) {
        throw new Error("There are two ComfyUI copies here and a launch script that may start either, so "
          + "SUTDio cannot tell which models folder is in use. Delete the files by hand instead.");
      }
      let busy;
      try { busy = await this.comfy.busy(); } catch {
        throw new Error("SUTDio could not check whether ComfyUI is making something, so nothing was deleted. "
          + "Stop ComfyUI from the connection menu, then delete again.");
      }
      if (busy) throw new Error("ComfyUI is making something. Wait for the queue to finish, then delete.");
      await this.comfy.release();
      const s = this.set(id); // read again: the confirmation may have been open for a while
      const dir = path.join(this.source(), "models");
      for (const f of s.files.filter((x) => s.deletes.some((d) => d.name === x.name))) {
        const dest = path.join(dir, f.subfolder, f.name);
        fs.rmSync(`${dest}.part`, { force: true });
        if (f.state !== "installed") continue;
        await this.unlink(dest);
        const files = this.known();
        if (files[f.name]) { delete files[f.name]; this.wizard.save(); }
      }
    });
  }

  async unlink(file) {
    const deadline = Date.now() + this.retryMs;
    for (;;) {
      try {
        return fs.unlinkSync(file);
      } catch (e) {
        if (e.code === "ENOENT") return;
        if (!IN_USE.has(e.code)) throw e;
        if (Date.now() >= deadline) {
          throw new Error(`${path.basename(file)} is in use or protected. Stop ComfyUI from the connection menu, then delete again.`);
        }
        await new Promise((r) => setTimeout(r, 500)); // ComfyUI needs a moment to let go
      }
    }
  }

  cancel() {
    if (this.job && this.job.kind === "download") this.wizard.cancel();
  }
}

function blockedText({ name, state }) {
  return state === "offline"
    ? `${name} is a link to a file that cannot be found. If it is on another drive, connect that drive.`
    : `A different file named ${name} is already in the models folder. Move or rename it first.`;
}

// The question asked before deleting: what goes, what it frees, and what stays.
function deleteQuestion(s, dir) {
  const gb = (b) => `${(b / 1e9).toFixed(1)} GB`;
  const lines = ["These files will be deleted for good:", ...s.deletes.map((f) => `  ${f.name} (${gb(f.bytes)})`)];
  for (const k of s.keeps) lines.push("", `${k.name} stays, because ${k.usedBy.join(" and ")} ${k.usedBy.length > 1 ? "use" : "uses"} it.`);
  for (const f of s.deletes) {
    if (f.partOf.length) lines.push("", `${f.name} is also part of ${f.partOf.join(" and ")}, which is partly on this computer.`);
  }
  lines.push("", `Folder: ${dir}`, "", "Your pictures are not touched. You can download the model again later.");
  return { message: `Delete ${s.label} and free ${gb(s.frees)}?`, detail: lines.join("\n") };
}

module.exports = { Library, sourceDir, ambiguousSource, fileState, inventory, deleteQuestion, comfyClient };
