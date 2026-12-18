// Interpreter discovery for the SUTDio server, the same chain as run.sh and run.bat:
// COMFY_PY, then the Python the setup wizard installed (when setup is complete), then the
// ComfyUI repo venv (repo/venv, where run.sh, run.bat and server.py all put it), then the
// py launcher on Windows or python3 elsewhere. Split from main.js so
// test/interpreters.test.mjs can run it against a fake home without Electron.
const path = require("path");

function resolveInterpreter(platform, home, env, exists, wizardPython = null) {
  const onWindows = platform === "win32";
  const comfy = (env.COMFY_PY || "").trim();
  if (comfy && exists(comfy)) return { cmd: comfy, pre: [] };
  if (wizardPython && exists(wizardPython)) return { cmd: wizardPython, pre: [], wizard: true };
  const parts = ["comfyui", "repo", "venv",
                 onWindows ? "Scripts" : "bin", onWindows ? "python.exe" : "python"];
  const venv = path.join(home, ...parts);
  if (exists(venv)) return { cmd: venv, pre: [] };
  return onWindows ? { cmd: "py", pre: ["-3"] } : { cmd: "python3", pre: [] };
}

module.exports = { resolveInterpreter };
