// Model recommendation and download for the setup wizard (docs/wizard-spec.md phase 2,
// issue #20). models.json pins every file by URL (an official repo at a fixed revision),
// SHA256, size and ComfyUI subfolder, and gives each set the VRAM and RAM it needs. The
// first set that fits is the primary pick, with at most two alternatives. Downloads go through download.js, so the allowlist, resume and
// checksum rules apply to every byte. Nothing is fetched until the student picks a model.
"use strict";

const fs = require("fs");
const path = require("path");
const { download, hashFile, WEIGHT_REPOS } = require("./download");
const { TIERS } = require("./detect");
const MANIFEST = require("./models.json");

const GIB = 1024 ** 3;
const DISK_MARGIN = 5 * GIB; // room for the .part file's last chunk, outputs and ComfyUI caches
// ComfyUI reads this file from its own folder at startup and adds the folders it lists to
// the model search path. SUTDio owns the file; comfyui.js keeps it across a repin.
const EXTRA_PATHS = "extra_model_paths.yaml";

function setFiles(id, manifest = MANIFEST) {
  const m = manifest.models[id];
  if (!m) throw new Error(`Unknown model: ${id}`);
  return m.files.map((name) => ({ name, ...manifest.files[name] }));
}

// What a file looked like when its SHA256 was last checked. Hashing a 16 GB model takes a
// minute, so a file is trusted without hashing only while its size and modification time
// are still the ones recorded when it was hashed; any change means hashing it again.
function stamp(file) {
  const st = fs.statSync(file);
  return { bytes: st.size, mtimeMs: st.mtimeMs };
}

function stillVerified(entry, file) {
  if (!entry || entry.status !== "done" || entry.mtimeMs === undefined) return false;
  try {
    const now = stamp(file);
    return now.bytes === entry.bytes && now.mtimeMs === entry.mtimeMs;
  } catch { return false; }
}

function setBytes(id, manifest = MANIFEST) {
  return setFiles(id, manifest).reduce((n, f) => n + f.size, 0);
}

// Is a manifest file usable already, for the bytes-left figure and the space check? Either the
// wizard downloaded it into models/, or it was recognized by hash in a folder of the student's
// (files[name].path) that still exists. This never hashes, so it judges by size, except that a
// file in models/ whose recorded stamp no longer matches counts as missing: it changed since it
// was hashed, and downloadSet may have to fetch it again, so the space check must allow for it.
// A file nothing records is judged by size alone; downloadSet still hashes it before trusting it.
function present(f, modelsDir, files = {}) {
  const known = files[f.name];
  if (known && known.status === "done" && known.path) {
    return fs.existsSync(known.path) && fs.statSync(known.path).size === f.size;
  }
  const dest = path.join(modelsDir, f.subfolder, f.name);
  if (known && known.status === "done" && known.mtimeMs !== undefined) return stillVerified(known, dest);
  return fs.existsSync(dest) && fs.statSync(dest).size === f.size;
}

// Bytes still to download for a set, counting files already present and partial downloads.
function remainingBytes(id, modelsDir, manifest = MANIFEST, files = {}) {
  let left = 0;
  for (const f of setFiles(id, manifest)) {
    if (present(f, modelsDir, files)) continue;
    const part = path.join(modelsDir, f.subfolder, f.name) + ".part";
    left += f.size - (fs.existsSync(part) ? Math.min(fs.statSync(part).size, f.size) : 0);
  }
  return left;
}

function describe(id, manifest = MANIFEST) {
  const m = manifest.models[id];
  return { id, label: m.label, license: m.license, licenseUrl: m.licenseUrl, note: m.note || "",
           bytes: setBytes(id, manifest), files: m.files.length };
}

// The VRAM and RAM to size for, in GiB. VRAM and the least RAM come from the tier, so a tier
// picked by hand counts; RAM above that is what the machine really has.
function capacity(tier, ramBytes) {
  const t = TIERS.find((x) => x.key === tier) || TIERS.at(-1);
  const ram = Math.max(t.ram, (ramBytes || 0) / GIB);
  return { vram: t.vram, ram: t.ramBelow ? Math.min(ram, t.ramBelow - 1) : ram };
}

// A set's `needs` lists the machines it runs on; meeting any one entry is enough. H3 has two:
// a big card holds either of its large files, a smaller one must offload into system RAM.
// Entries go from roomy to tight; the first one met gives the `caution` to show, if any.
// Sets with `setup: false` are offered only by the model manager (library.js) and may leave `needs` out.
function runsOn(model, { vram, ram }) {
  return model.needs.find((n) => vram >= n.vram && ram >= n.ram);
}

// What the wizard shows for a tier: the primary pick, up to two alternatives, a warning
// stated before any download, and whether the drive has room for what is left to fetch.
// `remaining(id)` gives the bytes still missing for a set; when the student already has
// part of a set that fits, the set with the least left to download becomes the primary
// pick; otherwise the order in models.json decides. `primary` is null when no set fits;
// setup can still finish without one.
function recommend(tier, { ramBytes = 0, freeBytes = null, manifest = MANIFEST, remaining = null } = {}) {
  const machine = capacity(tier, ramBytes);
  const left = (id) => (remaining ? remaining(id) : setBytes(id, manifest));
  const card = (id) => {
    const d = describe(id, manifest);
    const r = left(id);
    return { ...d, remaining: r, have: d.bytes - r, fits: freeBytes == null || freeBytes >= r + DISK_MARGIN };
  };
  let ids = Object.entries(manifest.models)
    .filter(([, m]) => m.setup !== false && m.status !== "candidate" && runsOn(m, machine))
    .map(([id]) => card(id));
  const started = ids.filter((c) => c.have > 0);
  if (started.length) {
    const best = started.reduce((a, b) => (b.remaining < a.remaining ? b : a));
    ids = [best, ...ids.filter((c) => c !== best)];
  }
  ids = ids.slice(0, 3);
  const cautions = new Set(ids.map((c) => runsOn(manifest.models[c.id], machine).caution));
  const warnings = ids.length ? [manifest.warnings[tier], ...[...cautions].map((c) => manifest.cautions[c])]
    : [manifest.noFit[tier] || manifest.noFit.low];
  return {
    tier,
    primary: ids[0] || null,
    alternatives: ids.slice(1),
    warning: warnings.filter(Boolean).join(" ") || null,
  };
}

// Download every missing file of a set into <ComfyUI>/models/<subfolder>. Progress is
// reported for the current file and for the whole set; state.files records each finished
// file, with the stamp it had when hashed, so a resume skips it without hashing it again.
// A file already in place is never taken on its size alone: unless its stamp matches,
// download() hashes it and fetches it again if the SHA256 is wrong. A file of the student's
// own folder (entry.path) is never overwritten; one that no longer matches stops the set.
async function downloadSet(ctx, id, manifest = MANIFEST) {
  const files = setFiles(id, manifest);
  const total = files.reduce((n, f) => n + f.size, 0);
  const modelsDir = path.join(ctx.p.comfy, "models");
  const known = (ctx.state && ctx.state.files) || {};
  let before = 0;
  for (const f of files) {
    const entry = known[f.name];
    if (entry && entry.status === "done" && entry.path) {
      if (!stillVerified(entry, entry.path)) {
        if (!fs.existsSync(entry.path) || (await hashFile(entry.path)) !== f.sha256) {
          throw new Error(`${path.basename(entry.path)} in your own folder (${path.dirname(entry.path)}) has changed `
            + "and no longer matches its pinned checksum. Replace it, or run setup again to look for it.");
        }
        Object.assign(entry, stamp(entry.path));
        if (ctx.save) ctx.save();
      }
      before += f.size;
      continue;
    }
    const dest = path.join(modelsDir, f.subfolder, f.name);
    if (!stillVerified(entry, dest)) {
      await download({
        url: f.url, dest, sha256: f.sha256, size: f.size, signal: ctx.signal, fetchImpl: ctx.fetchImpl,
        repos: WEIGHT_REPOS,
        onProgress: ({ done }) => ctx.onProgress && ctx.onProgress({ file: f.name, done, size: f.size,
                                                                   overall: before + done, total }),
      });
      if (ctx.state) ctx.state.files[f.name] = { status: "done", ...stamp(dest) };
      if (ctx.save) ctx.save();
    }
    before += f.size;
  }
  return { model: id, bytes: total };
}

// ComfyUI's extra_model_paths.yaml, listing the folder of every file recognized in the
// student's own folders, by ComfyUI subfolder. Double-quoted values are read the same by
// YAML and JSON.stringify, and ComfyUI splits each value on newlines into several folders.
function extraPathsYaml(files, manifest = MANIFEST) {
  const dirs = {};
  for (const [name, entry] of Object.entries(files)) {
    const f = manifest.files[name];
    if (!f || !entry || entry.status !== "done" || !entry.path) continue;
    // normalize first: path.dirname on Linux and macOS does not split on backslashes
    const dir = path.posix.dirname(entry.path.replaceAll("\\", "/"));
    (dirs[f.subfolder] ||= new Set()).add(dir);
  }
  const keys = Object.keys(dirs).sort();
  if (!keys.length) return null;
  const lines = ["# Written by SUTDio setup: folders where it found your own model files.",
                 "# They are used in place, never copied. Run setup again to change this.",
                 "sutdio_own_models:"];
  for (const k of keys) lines.push(`  ${k}: ${JSON.stringify([...dirs[k]].sort().join("\n"))}`);
  return lines.join("\n") + "\n";
}

function writeExtraPaths(comfyDir, files, manifest = MANIFEST) {
  const file = path.join(comfyDir, EXTRA_PATHS);
  const text = extraPathsYaml(files, manifest);
  if (!text) return fs.rmSync(file, { force: true });
  fs.mkdirSync(comfyDir, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
}

// "I already have the model files": look through a folder for files the manifest knows.
// Size narrows the candidates, the SHA256 decides. Matches are used where they are:
// ComfyUI is pointed at their folders through extra_model_paths.yaml, so nothing is
// copied or linked and the folder needs no write access. Nothing in it is changed.
// A renamed file keeps its own name, which ComfyUI will list (entry.as).
async function adoptFolder(ctx, folder, manifest = MANIFEST, onHashing) {
  const bySize = new Map();
  for (const [name, f] of Object.entries(manifest.files)) {
    if (!bySize.has(f.size)) bySize.set(f.size, []);
    bySize.get(f.size).push({ name, ...f });
  }
  const found = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) walk(full, depth + 1);
      else if (e.isFile() && /\.(safetensors|gguf)$/i.test(e.name)) {
        const size = fs.statSync(full).size;
        if (bySize.has(size)) found.push({ full, candidates: bySize.get(size) });
      }
    }
  };
  walk(folder, 0);
  const adopted = [];
  for (const { full, candidates } of found) {
    if (onHashing) onHashing(path.basename(full));
    const sha = await hashFile(full);
    const hit = candidates.find((c) => c.sha256 === sha);
    if (!hit) continue;
    ctx.state.files[hit.name] = { status: "done", ...stamp(full), path: full, as: path.basename(full) };
    adopted.push(hit.name);
  }
  if (adopted.length) writeExtraPaths(ctx.p.comfy, ctx.state.files, manifest);
  return adopted;
}

// The sets whose files are all in place already, e.g. after adopting a folder.
function completeSets(modelsDir, manifest = MANIFEST, files = {}) {
  return Object.keys(manifest.models).filter((id) => remainingBytes(id, modelsDir, manifest, files) === 0);
}

module.exports = {
  MANIFEST, EXTRA_PATHS, DISK_MARGIN, capacity, runsOn, setFiles, setBytes, remainingBytes, recommend, downloadSet,
  adoptFolder, completeSets, extraPathsYaml, writeExtraPaths,
};
