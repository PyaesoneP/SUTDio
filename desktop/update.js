// Pure version logic for the opt-in update check, kept separate so it is testable
// without an Electron runtime. Tags look like v0.3.0-beta.1; the shell strips the v.
"use strict";

function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+](.*))?$/.exec(String(v || ""));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] || ""] : null;
}

// True when `latest` is a newer release than `current`. Equal numbers with a prerelease
// suffix sit below the plain release (0.3.0-beta.1 < 0.3.0), and prerelease labels compare
// with numeric collation so beta.10 beats beta.2.
function isNewer(latest, current) {
  const a = parse(latest);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  if (a[3] === b[3]) return false;
  if (a[3] !== "" && b[3] === "") return false; // latest is a prerelease of the installed release
  if (a[3] === "" && b[3] !== "") return true; // latest is the release the installed prerelease waits for
  return a[3].localeCompare(b[3], undefined, { numeric: true }) > 0;
}

module.exports = { isNewer };
