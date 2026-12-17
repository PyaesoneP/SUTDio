// Model recommendation and download for the setup wizard (docs/wizard-spec.md phase 2,
// issue #20). models.json pins every file by URL (an official repo at a fixed revision),
// SHA256, size and ComfyUI subfolder. The tier from detect.js picks a primary set and at
// most two alternatives. Downloads go through download.js, so the allowlist, resume and
// checksum rules apply to every byte. Nothing is fetched until the student picks a model.
"use strict";

const fs = require("fs");
const path = require("path");
const { download, hashFile } = require("./download");
const MANIFEST = require("./models.json");

const GIB = 1024 ** 3;
const DISK_MARGIN = 5 * GIB; // room for the .part file's last chunk, outputs and ComfyUI caches

function setFiles(id, manifest = MANIFEST) {
  const m = manifest.models[id];
  if (!m) throw new Error(`Unknown model: ${id}`);
  return m.files.map((name) => ({ name, ...manifest.files[name] }));
}

function setBytes(id, manifest = MANIFEST) {
  return setFiles(id, manifest).reduce((n, f) => n + f.size, 0);
}

// Bytes still to download for a set, given what is already in models/ (complete or partial).
function remainingBytes(id, modelsDir, manifest = MANIFEST) {
  let left = 0;
  for (const f of setFiles(id, manifest)) {
    const dest = path.join(modelsDir, f.subfolder, f.name);
    if (fs.existsSync(dest) && fs.statSync(dest).size === f.size) continue;
    const part = `${dest}.part`;
    left += f.size - (fs.existsSync(part) ? Math.min(fs.statSync(part).size, f.size) : 0);
  }
  return left;
}

function describe(id, manifest = MANIFEST) {
  const m = manifest.models[id];
  return { id, label: m.label, license: m.license, licenseUrl: m.licenseUrl, note: m.note || "",
           bytes: setBytes(id, manifest), files: m.files.length };
}

// What the wizard shows for a tier: the primary pick, up to two alternatives, a warning
// stated before any download, and whether the drive has room. `primary` is null when no
// set in the manifest fits; the student can still finish setup and add a model later.
function recommend(tier, { freeBytes = null, manifest = MANIFEST } = {}) {
  const t = manifest.tiers[tier] || manifest.tiers.low;
  const withRoom = (d) => ({ ...d, fits: freeBytes == null || freeBytes >= d.bytes + DISK_MARGIN });
  return {
    tier,
    primary: t.primary ? withRoom(describe(t.primary, manifest)) : null,
    alternatives: (t.alternatives || []).slice(0, 2).map((id) => withRoom(describe(id, manifest))),
    warning: t.warning || null,
  };
}

// Download every file of a set into <ComfyUI>/models/<subfolder>. Progress is reported
// for the current file and for the whole set; state.files records each finished file so a
// resume skips it without hashing it again.
async function downloadSet(ctx, id, manifest = MANIFEST) {
  const files = setFiles(id, manifest);
  const total = files.reduce((n, f) => n + f.size, 0);
  const modelsDir = path.join(ctx.p.comfy, "models");
  let before = 0;
  for (const f of files) {
    const dest = path.join(modelsDir, f.subfolder, f.name);
    const known = ctx.state && ctx.state.files[f.name];
    if (!(known && known.status === "done" && fs.existsSync(dest) && fs.statSync(dest).size === f.size)) {
      await download({
        url: f.url, dest, sha256: f.sha256, size: f.size, signal: ctx.signal, fetchImpl: ctx.fetchImpl,
        onProgress: ({ done }) => ctx.onProgress && ctx.onProgress({ file: f.name, done, size: f.size,
                                                                   overall: before + done, total }),
      });
      if (ctx.state) ctx.state.files[f.name] = { status: "done", bytes: f.size };
      if (ctx.save) ctx.save();
    }
    before += f.size;
  }
  return { model: id, bytes: total };
}

// "I already have weights": look through a folder for files the manifest knows. Size
// narrows the candidates, the SHA256 decides. Each match is hard-linked into models/
// (same drive, no copy, no admin) or copied when the folder is on another drive. Nothing
// in the source folder is changed. Returns the recognized file names.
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
    const dest = path.join(ctx.p.comfy, "models", hit.subfolder, hit.name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(dest)) {
      try {
        fs.linkSync(full, dest);
      } catch {
        fs.copyFileSync(full, dest);
      }
    }
    if (ctx.state) ctx.state.files[hit.name] = { status: "done", bytes: hit.size };
    adopted.push(hit.name);
  }
  return adopted;
}

// The sets whose files are all in place already, e.g. after adopting a folder.
function completeSets(modelsDir, manifest = MANIFEST) {
  return Object.keys(manifest.models).filter((id) => remainingBytes(id, modelsDir, manifest) === 0);
}

module.exports = { MANIFEST, setFiles, setBytes, remainingBytes, recommend, downloadSet, adoptFolder, completeSets };
