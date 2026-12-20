// Hardware detection: parsers against captured output (fixtures/detect), the fallback
// order, the AdapterRAM 4 GB ceiling, and the tier table from docs/wizard-spec.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const D = require("../wizard/detect.js");
const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "detect");
const fixture = (name) => fs.readFileSync(path.join(FIX, name), "utf8");
const GIB = 1024 ** 3;

test("nvidia-smi: name, VRAM in MiB and driver, CRLF tolerated", () => {
  assert.deepEqual(D.parseNvidiaSmi(fixture("nvidia-smi-laptop.txt")),
                   [{ name: "NVIDIA GeForce RTX 5070 Ti Laptop GPU", vramMb: 12227, vendor: "nvidia", driver: "610.88" }]);
  assert.deepEqual(D.parseNvidiaSmi("NVIDIA RTX A4000, 16376"),
                   [{ name: "NVIDIA RTX A4000", vramMb: 16376, vendor: "nvidia" }]);
  assert.deepEqual(D.parseNvidiaSmi(""), []);
  assert.deepEqual(D.parseNvidiaSmi("'nvidia-smi' is not recognized"), []);
});

test("CIM: the 4 GB AdapterRAM ceiling is flagged, not trusted", () => {
  const gpus = D.parseCim(fixture("cim-two-adapters.json"));
  assert.equal(gpus.length, 2);
  assert.equal(gpus[0].vendor, "nvidia");
  assert.equal(gpus[0].vramAtLeast, true);
  assert.equal(gpus[1].vramAtLeast, undefined);
  assert.equal(D.pickGpu(gpus).name, "NVIDIA GeForce RTX 5070 Ti Laptop GPU");
});

test("CIM: a single adapter comes back as an object", () => {
  const gpus = D.parseCim(fixture("cim-one-adapter.json"));
  assert.deepEqual(gpus, [{ name: "Intel(R) UHD Graphics", vramMb: 1024, vendor: "intel" }]);
  assert.deepEqual(D.parseCim("not json"), []);
});

test("system_profiler: discrete VRAM and Apple unified memory", () => {
  const json = JSON.stringify({ SPDisplaysDataType: [
    { _name: "AMD Radeon Pro 5500M", sppci_model: "AMD Radeon Pro 5500M", spdisplays_vram: "8 GB" },
    { _name: "Apple M2 Pro", sppci_model: "Apple M2 Pro" },
  ] });
  const [amd, apple] = D.parseSystemProfiler(json, 32 * GIB);
  assert.equal(amd.vramMb, 8192);
  assert.equal(apple.unified, true);
  assert.equal(Math.round(apple.vramMb / 1024), 21);
});

test("lspci: names only", () => {
  const text = "00:02.0 VGA compatible controller: Intel Corporation Alder Lake-P GT2 (rev 0c)\n" +
               "01:00.0 3D controller: NVIDIA Corporation AD106M [GeForce RTX 4070 Max-Q] (rev a1)\n" +
               "00:1f.3 Audio device: Intel Corporation Alder Lake PCH-P";
  const gpus = D.parseLspci(text);
  assert.equal(gpus.length, 2);
  assert.equal(D.pickGpu(gpus).name, "NVIDIA Corporation AD106M [GeForce RTX 4070 Max-Q]");
});

test("tiers follow the spec table", () => {
  const t = (vramGb, ramGb, cuda = true) => D.tierFor({ vramMb: vramGb * 1024 - 100, ramBytes: ramGb * GIB - 0.6 * GIB, cuda });
  assert.equal(t(24, 16), "vram24");
  assert.equal(t(16, 32), "vram16");
  assert.equal(t(16, 16), "vram8");        // RAM, not VRAM, gates H3
  assert.equal(t(12, 32), "vram8-ram32"); // this laptop
  assert.equal(t(8, 32), "vram8-ram32");
  assert.equal(t(8, 16), "vram8");
  assert.equal(t(6, 16), "vram6");
  assert.equal(t(4, 16), "vram4");
  assert.equal(t(2, 16), "low");
  assert.equal(t(24, 64, false), "low");  // no CUDA driver, no GPU tier
});

test("detect: nvidia-smi first, no fallback probe when it answers", async () => {
  const calls = [];
  const exec = async (cmd) => { calls.push(cmd); return cmd === "nvidia-smi" ? fixture("nvidia-smi-laptop.txt") : ""; };
  const hw = await D.detect({ platform: "win32", exec, totalmem: () => 33778274304, target: "x", free: () => 400 * GIB });
  assert.deepEqual(calls, ["nvidia-smi"]);
  assert.equal(hw.tier, "vram8-ram32");
  assert.equal(hw.driver, "610.88");
  assert.equal(D.summary(hw), "NVIDIA GeForce RTX 5070 Ti Laptop GPU, 12 GB VRAM, 31 GB RAM, 400 GB free");
});

test("detect: falls back to CIM on Windows and never throws when everything fails", async () => {
  const exec = async (cmd) => (cmd === "powershell.exe" ? fixture("cim-two-adapters.json") : "");
  const hw = await D.detect({ platform: "win32", exec, totalmem: () => 16 * GIB });
  assert.equal(hw.cuda, false);
  assert.equal(hw.tier, "low");
  assert.match(D.summary(hw), /at least 4 GB VRAM/);

  const none = await D.detect({ platform: "linux", exec: async () => "", totalmem: () => 8 * GIB });
  assert.equal(none.gpu, null);
  assert.equal(none.tier, "low");
  assert.equal(D.summary(none), "No GPU found, 8 GB RAM");
});

test("every tier key is unique and the last tier catches everything", () => {
  const keys = D.TIERS.map((t) => t.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(D.TIERS.at(-1).vram, 0);
});

test("free disk is read from the nearest existing folder, without creating the target", () => {
  const target = path.join(FIX, "not", "there", "yet");
  const free = D.freeBytes(target);
  assert.ok(free > 0);
  assert.equal(fs.existsSync(path.join(FIX, "not")), false);
});
