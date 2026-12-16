// Interpreter discovery against a fake home: the venv must be found where run.sh and
// run.bat put it (repo/venv), and COMFY_PY must win when it exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { resolveInterpreter } = require("../interpreters.js");

const WIN_PY = (home) => path.join(home, "comfyui", "repo", "venv", "Scripts", "python.exe");
const POSIX_PY = (home) => path.join(home, "comfyui", "repo", "venv", "bin", "python");

test("windows: finds the venv the entry scripts create", () => {
  const home = "C:\\Users\\student";
  const got = resolveInterpreter("win32", home, {}, (p) => p === WIN_PY(home));
  assert.equal(got.cmd, WIN_PY(home));
  assert.deepEqual(got.pre, []);
});

test("posix: finds the venv the entry scripts create", () => {
  const home = "/home/student";
  const got = resolveInterpreter("linux", home, {}, (p) => p === POSIX_PY(home));
  assert.equal(got.cmd, POSIX_PY(home));
  assert.deepEqual(got.pre, []);
});

test("COMFY_PY wins when it exists", () => {
  const home = "/home/student";
  const got = resolveInterpreter("linux", home, { COMFY_PY: "/opt/py/bin/python" },
                                 (p) => p === "/opt/py/bin/python" || p === POSIX_PY(home));
  assert.equal(got.cmd, "/opt/py/bin/python");
});

test("a COMFY_PY that does not exist is skipped", () => {
  const home = "/home/student";
  const got = resolveInterpreter("linux", home, { COMFY_PY: "/opt/gone/python" },
                                 (p) => p === POSIX_PY(home));
  assert.equal(got.cmd, POSIX_PY(home));
});

test("falls back to py -3 on windows, python3 elsewhere, with no venv", () => {
  const none = () => false;
  assert.deepEqual(resolveInterpreter("win32", "C:\\Users\\s", {}, none),
                   { cmd: "py", pre: ["-3"] });
  assert.deepEqual(resolveInterpreter("linux", "/home/s", {}, none),
                   { cmd: "python3", pre: [] });
});
