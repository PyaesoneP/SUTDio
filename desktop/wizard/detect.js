// Hardware preflight for the setup wizard (docs/wizard-spec.md phase 0, issue #55).
// Reads GPU name and VRAM, system RAM and free disk, and maps them to one of seven tier
// keys for the model recommendation. Detection never blocks the wizard: every probe has a
// timeout, every failure falls through to the next method, and the student can always
// pick a tier by hand. Nothing here leaves the machine.
"use strict";

const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const PROBE_MS = 8000;
// Win32_VideoController.AdapterRAM is a 32-bit field: drivers report any card of 4 GB
// or more as just under 4 GB. A value at that ceiling says "at least 4 GB", nothing more.
const ADAPTER_RAM_CEILING = 4293918720;

// Ordered best first. `vram` and `ram` are the minimums in GiB; the first tier a machine
// meets wins. A 12 GB card sits in the 8 GB tiers: the next tier up needs 16. `ramBelow`
// keeps a hand-picked "under 32 GB" honest on a machine that has more.
const TIERS = [
  { key: "vram24", vram: 22, ram: 0, label: "24 GB VRAM or more" },
  { key: "vram16", vram: 15, ram: 30, label: "16 GB VRAM, 32 GB RAM or more" },
  { key: "vram8-ram32", vram: 7.5, ram: 30, label: "8 to 15 GB VRAM, 32 GB RAM or more" },
  { key: "vram8", vram: 7.5, ram: 0, ramBelow: 30, label: "8 to 23 GB VRAM, under 32 GB RAM" },
  { key: "vram6", vram: 5.5, ram: 0, label: "6 GB VRAM" },
  { key: "vram4", vram: 3.5, ram: 0, label: "4 GB VRAM" },
  { key: "low", vram: 0, ram: 0, label: "Under 4 GB VRAM, or no NVIDIA GPU" },
];
// RAM is compared at 30 GiB: a "32 GB" machine reports about 31.4 GiB to the OS.

function tierFor({ vramMb, ramBytes, cuda }) {
  if (!cuda || !vramMb) return "low"; // the CUDA wheels are what make the upper tiers usable
  const vram = vramMb / 1024;
  const ram = (ramBytes || 0) / GIB;
  return TIERS.find((t) => vram >= t.vram && ram >= t.ram).key;
}

// ---------------------------------------------------------------- parsers (tested)
// nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits
// The driver version decides the PyTorch CUDA build (runtime.js).
function parseNvidiaSmi(text) {
  return String(text || "").split(/\r?\n/).map((line) => {
    const m = /^(.+?),\s*(\d+)\s*(?:,\s*([\d.]+))?\s*$/.exec(line.trim());
    if (!m) return null;
    const gpu = { name: m[1].trim(), vramMb: Number(m[2]), vendor: "nvidia" };
    if (m[3]) gpu.driver = m[3];
    return gpu;
  }).filter(Boolean);
}

// Get-CimInstance Win32_VideoController | Select Name,AdapterRAM | ConvertTo-Json
// (one adapter comes back as an object, several as an array)
function parseCim(text) {
  let rows;
  try {
    rows = JSON.parse(String(text || "").trim() || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) rows = [rows];
  return rows.filter((r) => r && r.Name).map((r) => {
    const bytes = Number(r.AdapterRAM) || 0;
    const gpu = { name: String(r.Name).trim(), vramMb: Math.round(bytes / MIB), vendor: vendorOf(r.Name) };
    if (bytes >= ADAPTER_RAM_CEILING) gpu.vramAtLeast = true;
    return gpu;
  });
}

// system_profiler SPDisplaysDataType -json. Apple silicon shares system memory with the
// GPU and reports no VRAM figure, so its usable share is estimated from RAM.
function parseSystemProfiler(text, ramBytes) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  return (data.SPDisplaysDataType || []).map((d) => {
    const name = String(d.sppci_model || d._name || "").trim();
    const raw = d.spdisplays_vram || d.spdisplays_vram_shared || "";
    const m = /(\d+(?:\.\d+)?)\s*(GB|MB)/i.exec(raw);
    if (m) {
      return { name, vramMb: Math.round(Number(m[1]) * (/gb/i.test(m[2]) ? 1024 : 1)), vendor: vendorOf(name) };
    }
    if (/^apple/i.test(name)) {
      return { name, vramMb: Math.round((ramBytes || 0) * 0.66 / MIB), vendor: "apple", unified: true };
    }
    return { name, vramMb: 0, vendor: vendorOf(name) };
  }).filter((g) => g.name);
}

// lspci: names only; VRAM on Linux comes from nvidia-smi when the driver is there
function parseLspci(text) {
  return String(text || "").split(/\r?\n/)
    .map((line) => /(?:VGA compatible controller|3D controller|Display controller):\s*(.+?)(?:\s*\(rev [^)]+\))?$/.exec(line))
    .filter(Boolean)
    .map((m) => ({ name: m[1].trim(), vramMb: 0, vendor: vendorOf(m[1]) }));
}

function vendorOf(name) {
  const n = String(name).toLowerCase();
  if (n.includes("nvidia") || n.includes("geforce") || n.includes("quadro")) return "nvidia";
  if (n.includes("amd") || n.includes("radeon")) return "amd";
  if (n.includes("intel")) return "intel";
  if (n.includes("apple")) return "apple";
  return "other";
}

// The first NVIDIA GPU wins (multi-GPU is out of scope), else the one with the most VRAM.
function pickGpu(gpus) {
  if (!gpus.length) return null;
  return gpus.find((g) => g.vendor === "nvidia") || [...gpus].sort((a, b) => b.vramMb - a.vramMb)[0];
}

// ------------------------------------------------------------------------- probes
function run(cmd, args) {
  return new Promise((done) => {
    execFile(cmd, args, { timeout: PROBE_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
             (err, stdout) => done(err ? "" : String(stdout)));
  });
}

// Free space on the drive `target` will live on. Detection is read only, so it measures the
// nearest folder that already exists instead of creating `target`.
function freeBytes(target) {
  let dir = target;
  while (dir && !fs.existsSync(dir)) {
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

// target: the folder the runtime and models will land in, to measure its drive.
async function detect({ target, platform = process.platform, exec = run,
                        totalmem = os.totalmem, free = freeBytes } = {}) {
  const ramBytes = totalmem();
  let gpus = parseNvidiaSmi(await exec("nvidia-smi", ["--query-gpu=name,memory.total,driver_version",
                                                      "--format=csv,noheader,nounits"]));
  const cuda = gpus.length > 0; // nvidia-smi answering means a working driver
  if (!gpus.length && platform === "win32") {
    gpus = parseCim(await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress"]));
  } else if (!gpus.length && platform === "darwin") {
    gpus = parseSystemProfiler(await exec("system_profiler", ["SPDisplaysDataType", "-json"]), ramBytes);
  } else if (!gpus.length) {
    gpus = parseLspci(await exec("lspci", []));
  }
  const gpu = pickGpu(gpus);
  const hw = {
    os: platform,
    gpu: gpu ? gpu.name : null,
    vramMb: gpu ? gpu.vramMb : 0,
    vramAtLeast: Boolean(gpu && gpu.vramAtLeast),
    unified: Boolean(gpu && gpu.unified),
    cuda,
    driver: (gpu && gpu.driver) || null,
    ramBytes,
    freeBytes: target ? free(target) : null,
  };
  hw.tier = tierFor({ vramMb: hw.vramMb, ramBytes, cuda });
  return hw;
}

// The one honest line the wizard shows, e.g.
// "NVIDIA GeForce RTX 4070, 12 GB VRAM, 32 GB RAM, 410 GB free"
function summary(hw) {
  const gb = (b) => `${Math.round(b / GIB)} GB`;
  const parts = [hw.gpu || "No GPU found"];
  if (hw.vramMb) {
    const v = `${Math.round(hw.vramMb / 1024)} GB`;
    parts.push(hw.unified ? `${v} usable shared memory` : `${hw.vramAtLeast ? "at least " : ""}${v} VRAM`);
  }
  parts.push(`${gb(hw.ramBytes)} RAM`);
  if (hw.freeBytes != null) parts.push(`${gb(hw.freeBytes)} free`);
  return parts.join(", ");
}

module.exports = {
  TIERS, tierFor, detect, summary, pickGpu, freeBytes,
  parseNvidiaSmi, parseCim, parseSystemProfiler, parseLspci,
};
