// Fail if a packaged app.asar is missing a runtime shell file. A missing entry is an
// app that dies at require() or loadFile() before any window opens, which no other
// check here catches. CI runs this on the Linux staging build and on the installed
// app.asar after the NSIS silent install. Usage:
//   node scripts/check-asar.js <app.asar> /main.js /preload.js ...
const { listPackage } = require("@electron/asar");

const [asarPath, ...entries] = process.argv.slice(2);
if (!asarPath || entries.length === 0) {
  console.error("usage: node scripts/check-asar.js <app.asar> /main.js [/preload.js ...]");
  process.exit(2);
}
// listPackage returns native separators, so \main.js on Windows: compare as posix
const present = new Set(listPackage(asarPath).map((p) => p.replaceAll("\\", "/")));
const missing = entries.filter((e) => !present.has(e));
if (missing.length) {
  console.error("missing from " + asarPath + ":\n  " + missing.join("\n  "));
  process.exit(1);
}
console.log("asar ok: all " + entries.length + " required entries present");
