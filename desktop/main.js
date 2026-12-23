// SUTDio desktop shell. Starts the local Python server, opens the served UI in one
// window, and lives in the tray. Closing the window hides it so queued renders keep
// running; Quit stops the server it started and exits. On a machine with no usable
// Python it shows the setup wizard (wizard/) first. No other native surface.
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, shell, nativeImage, dialog, clipboard, screen } = require("electron");
const { spawn, execFile } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fileURLToPath } = require("url");
const { resolveInterpreter } = require("./interpreters");
const { pickLatest } = require("./update.js");
const { Wizard } = require("./wizard/index.js");
const { Library, deleteQuestion } = require("./wizard/library.js");
const comfyui = require("./wizard/comfyui.js");
const { runCmd } = require("./wizard/runtime.js");

const ON_WINDOWS = process.platform === "win32";
const MARKER = "<title>SUTDio</title>"; // the same page check server.py uses on re-launch
const DEFAULT_PORT = 8190;
const READY_TIMEOUT_MS = 45000;
const PROBE_TIMEOUT_MS = 700;
const STDERR_TAIL = 4000; // chars of server stderr kept for the error page

let win = null;
let tray = null;
let server = null; // the child we spawned, null while attached to one that was already running
let serverStopped = null; // { code, signal } once the child is gone
let spawnError = null;
let quitting = false;
let booting = false; // one boot at a time, so a Retry click cannot double-start the server
let port = DEFAULT_PORT;
let stderrTail = "";
let wizard = null; // the setup wizard driver; its state lives in userData/wizard.json
let library = null; // the model manager behind the app's Models page

// server.py and its folders: copied to resources/ by electron-builder when packaged
// (they must stay outside the asar so Python can read them), repo root in a checkout.
const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.py");
const BUILD = path.join(__dirname, "build");

const origin = () => `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---------------------------------------------------------------- configuration
// Settings live in config.json next to the run log (on Windows:
// %APPDATA%\SUTDio\config.json). Known keys: port, updateCheck. Command line --port wins.
function configPath() {
  return path.join(app.getPath("userData"), "config.json");
}

function logPath() {
  // Settings and the run log live in app data, not the install folder, so they
  // survive upgrades and an uninstall that keeps the student's records.
  return path.join(app.getPath("userData"), "runs.jsonl");
}

// A plain JSON object or nothing: a config.json holding null, a list or a number is ignored
// like a missing one, so start-up never stops on it.
function readJsonObject(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function readConfig() {
  return readJsonObject(configPath());
}

function cliPort() {
  const argv = process.argv;
  for (let i = 0; i + 1 < argv.length; i++) {
    if (argv[i] === "--port" && /^\d{1,5}$/.test(argv[i + 1])) return Number(argv[i + 1]);
  }
  return null;
}

function resolvePort() {
  const raw = cliPort() ?? readConfig().port ?? DEFAULT_PORT;
  const p = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (!Number.isInteger(p) || p < 1 || p > 65535) {
    return { error: `The port must be a whole number from 1 to 65535, got ${JSON.stringify(raw)} ` +
                     `(set "port" in ${configPath()} or pass --port).` };
  }
  return { port: p };
}

// -------------------------------------------------------------------- server boot
// The same discovery chain as run.sh and run.bat, in interpreters.js: COMFY_PY, then
// the setup wizard's Python, then the ComfyUI repo venv (repo/venv), then py -3 or
// python3. A missing aiohttp surfaces as the child's stderr tail on the error page.
function interpreter() {
  const target = wizard && wizard.launchTarget();
  return resolveInterpreter(process.platform, os.homedir(), process.env, (p) => fs.existsSync(p),
                            target ? target.python : null);
}

// Setup is needed when the wizard has not finished and nothing else can run the server:
// a COMFY_PY or the repo venv from a manual install keeps working as before, unless the
// student already started the wizard (then it finishes what it began).
function needsSetup() {
  if (wizard.launchTarget()) return false;
  const found = resolveInterpreter(process.platform, os.homedir(), process.env, (p) => fs.existsSync(p));
  const manual = found.cmd !== "py" && found.cmd !== "python3";
  return !(manual && wizard.untouched());
}

function probe() {
  return new Promise((done) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/", timeout: PROBE_TIMEOUT_MS }, (res) => {
      let body = "";
      res.on("data", (d) => { if (body.length < 65536) body += d; });
      res.on("end", () => done(body.includes(MARKER)));
      res.on("error", () => done(false));
      setTimeout(() => req.destroy(), PROBE_TIMEOUT_MS).unref(); // half-open servers answer, then stall
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(false));
  });
}

function stopServer() {
  if (!server || server.pid === undefined || server.exitCode !== null) return;
  if (ON_WINDOWS) {
    // py.exe runs python.exe as its child, so stop the whole tree (same tool server.py uses).
    execFile("taskkill", ["/PID", String(server.pid), "/T", "/F"], () => {});
  } else {
    server.kill();
  }
}

async function boot() {
  if (booting) return;
  booting = true;
  try {
    showWait();
    stderrTail = "";
    serverStopped = null;
    spawnError = null;

    if (await probe()) return openUI(); // a server is already up (started by hand, or an earlier instance): attach

    const interp = interpreter();
    const args = [...interp.pre, SERVER, "--no-browser", "--port", String(port), "--log", logPath()];
    const target = wizard && wizard.launchTarget();
    if (target && interp.cmd === target.python) args.push("--comfy-dir", target.comfyDir); // Start ComfyUI finds it
    server = spawn(interp.cmd, args, { cwd: ROOT, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    server.stderr.setEncoding("utf8");
    server.stderr.on("data", (d) => { stderrTail = (stderrTail + d).slice(-STDERR_TAIL); });
    server.on("error", (e) => { spawnError = `Could not run ${interp.cmd}: ${e.message}`; });
    server.on("exit", (code, signal) => { serverStopped = { code, signal }; });

    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(250);
      if (await probe()) return openUI(); // also covers the server exiting 0 onto an existing instance
      if (spawnError) return fail("no-python", spawnError);
      if (serverStopped) {
        await sleep(300); // let the last stderr chunks land before quoting them
        break;
      }
    }
    if (serverStopped) {
      const why = serverStopped.signal ? `signal ${serverStopped.signal}`
                                       : `exit code ${serverStopped.code}`;
      let detail = `The server stopped before it was ready (${why}).`;
      if (stderrTail.trim()) {
        detail += `\n\nLast server output:\n${stderrTail.trimEnd()}`;
      } else if (serverStopped.code === 0) {
        detail += " It exited quietly. Another program may already use the port.";
      }
      fail("exited", detail);
    } else {
      fail("timeout", `The server did not answer on ${origin()} within ${READY_TIMEOUT_MS / 1000} seconds. ` +
                      `Check that nothing else uses port ${port}.`);
    }
  } finally {
    booting = false;
  }
}

function fail(reason, detail) {
  stopServer(); // a half-started child would hold the port and confuse the retry
  showError(reason, detail);
}

// -------------------------------------------------------------------------- window
function boundsPath() {
  return path.join(app.getPath("userData"), "window.json");
}

// The last window placement, kept only where it makes sense: whole-number sizes from the
// minimum up, and a position only if the window would still overlap a screen (a monitor
// unplugged since leaves it off every screen otherwise). Anything else falls back to defaults.
const MIN_W = 900, MIN_H = 600;
function cleanBounds(raw, workAreas) {
  const whole = (n) => Number.isInteger(n) && Math.abs(n) < 100000;
  const out = { maximized: raw.maximized === true };
  if (whole(raw.width) && whole(raw.height) && raw.width >= MIN_W && raw.height >= MIN_H) {
    out.width = raw.width;
    out.height = raw.height;
  }
  const w = out.width || 1440, h = out.height || 900;
  if (whole(raw.x) && whole(raw.y) && workAreas.some((a) =>
    raw.x < a.x + a.width && raw.x + w > a.x && raw.y < a.y + a.height && raw.y + h > a.y)) {
    out.x = raw.x;
    out.y = raw.y;
  }
  return out;
}

function savedBounds() {
  return cleanBounds(readJsonObject(boundsPath()), screen.getAllDisplays().map((d) => d.workArea));
}

function saveBounds() {
  if (!win) return;
  const maximized = win.isMaximized();
  const b = maximized ? win.getNormalBounds() : win.getBounds();
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(boundsPath(), JSON.stringify({ ...b, maximized }));
  } catch {
    /* losing window placement is not worth an error dialog */
  }
}

function createWindow() {
  const b = savedBounds();
  win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width || 1440, height: b.height || 900,
    minWidth: MIN_W, minHeight: MIN_H, // the UI breaks below about 680px
    title: "SUTDio",
    icon: path.join(BUILD, ON_WINDOWS ? "icon.ico" : "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      // The preload gives the shell's own file:// pages Retry and the setup wizard, and the
      // served UI's page the model manager; any other page gets no bridge at all.
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      // the preload hands the model manager only to the page on this exact origin
      additionalArguments: [`--sutdio-port=${port}`],
    },
  });
  win.on("close", (e) => {
    saveBounds();
    if (!quitting && tray) { // X hides: queued renders finish, Quit in the tray ends it
      e.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" }; // the app never opens extra windows
  });
  // The window shows only the app; links elsewhere open in the browser. Compare parsed origins:
  // a prefix test lets http://127.0.0.1:8190@evil.example/ through, whose host is evil.example.
  const stayInApp = (e, url) => {
    if (!sameOrigin(url)) {
      e.preventDefault();
      openExternal(url);
    }
  };
  win.webContents.on("will-navigate", stayInApp);
  win.webContents.on("will-redirect", stayInApp);
  win.webContents.on("did-fail-load", (e, code, desc, url, isMainFrame) => {
    // the server went away under an open UI: fall back to the wait page and bring it back
    // (-3 is ERR_ABORTED: an interrupted navigation, not a dead server)
    if (isMainFrame && !quitting && code !== -3 && url.startsWith(origin() + "/")) boot();
  });
}

function sameOrigin(url) {
  try { return new URL(url).origin === origin(); } catch { return false; }
}

function openExternal(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:") shell.openExternal(url);
  } catch {
    /* not a URL we can open safely */
  }
}

function showWin() {
  if (!win) createWindow();
  win.show();
  win.focus();
  if (savedBounds().maximized) win.maximize();
}

function showWait() {
  if (win) win.loadFile(path.join(__dirname, "wait.html"), { query: { port: String(port) } });
}

function showError(reason, detail) {
  if (win) {
    win.loadFile(path.join(__dirname, "error.html"),
                 { query: { reason, detail: detail || "", port: String(port), config: configPath() } });
  }
}

function showWizard() {
  if (!win) createWindow();
  win.loadFile(path.join(__dirname, "wizard.html"));
  win.show();
}

function openUI() {
  if (win) win.loadURL(`${origin()}/`);
  checkForUpdate(); // off by default, async, and cannot delay the line above
}

// The served app, as opposed to the shell's own wait, error and setup pages.
const showsApp = () => Boolean(win && win.webContents.getURL().startsWith(origin() + "/"));

// Models is a page of the app. Until the app is up, the window shows what it is waiting for.
function showModels() {
  showWin();
  if (showsApp()) win.webContents.send("show-models");
}

// The folder server.py looks for ComfyUI in: what setup chose, else server.py's default.
function comfyDir() {
  const target = wizard.launchTarget();
  return target ? target.comfyDir : path.join(os.homedir(), "comfyui");
}

function modelsEvent(event, payload) {
  if (!showsApp()) return;
  if (event === "changed") win.webContents.send("models-changed");
  else win.webContents.send("models-event", event, payload);
}

// Downloads and deletes run in the background and report through models-event. The delete
// question is a native dialog with the list main.js worked out, so no page can skip it.
async function modelsAction(action, arg) {
  const set = library.set(String(arg || ""));
  switch (action) {
    case "view": library.open(); break;
    case "download": if (set) library.download(set.id); break;
    case "cancel": library.cancel(); break;
    case "delete": {
      if (!set || !set.deletes.length || wizard.busy()) break;
      const r = await dialog.showMessageBox(win, { type: "warning", buttons: ["Cancel", "Delete"],
        defaultId: 0, cancelId: 0, noLink: true, ...deleteQuestion(set, library.view().dir) });
      if (r.response === 1) library.remove(set.id);
      break;
    }
    case "license": if (set && set.licenseUrl.startsWith("https://huggingface.co/")) openExternal(set.licenseUrl); break;
    case "folder": { const { dir } = library.view(); if (dir) shell.openPath(dir); break; }
    case "setup": showWizard(); return null;
    default: return null;
  }
  return library.view();
}

// ---------------------------------------------------------------------------- tray
function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(path.join(BUILD, "tray-icon.png")));
  } catch {
    tray = null; // some Linux sessions have no tray; closing the window quits normally then
    return;
  }
  tray.setToolTip("SUTDio");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open SUTDio", click: showWin },
    { label: "Models\u2026", click: showModels },
    { label: "Run setup\u2026", click: showWizard },
    { type: "separator" },
    { label: "Quit SUTDio", click: () => app.quit() },
  ]));
  tray.on("click", showWin);
}

// -------------------------------------------------------------------------- setup
// The wait, error and wizard pages are local files; the served UI is http. Only those three
// files, as the window's top frame, may retry the server or drive setup: not any file: URL.
const SHELL_PAGES = ["wait.html", "error.html", "wizard.html"].map((f) => path.join(__dirname, f));
function fromShellPage(e) {
  if (!win || e.sender !== win.webContents || !e.senderFrame || e.senderFrame.parent) return false;
  let file;
  try { file = fileURLToPath(e.senderFrame.url); } catch { return false; }
  const same = (a, b) => (ON_WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b);
  return SHELL_PAGES.some((p) => same(path.resolve(file), p));
}

// Only the app's own page may manage models. ComfyUI and its custom nodes are proxied under
// the same origin, so the path counts too, and so does being the window's top frame.
function fromApp(e) {
  if (!win || e.sender !== win.webContents || !e.senderFrame || e.senderFrame.parent) return false;
  const u = new URL(e.senderFrame.url);
  return u.origin === origin() && u.pathname === "/";
}

async function pickFolder(title) {
  const r = await dialog.showOpenDialog(win, { title, properties: ["openDirectory"] });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
}

// One entry point for the page. Long actions run in the background and report through
// wizard-event; the call itself returns at once with the current view.
async function wizardAction(action, arg) {
  switch (action) {
    case "view": break;
    case "detect": wizard.detect(); break;
    case "install": wizard.install(); break;
    case "pick": wizard.pickModel(typeof arg === "string" ? arg : null); break;
    case "skip-model": wizard.pickModel(null); break;
    case "retry-smoke": wizard.retrySmoke(); break;
    case "skip-smoke": wizard.skipSmoke(); break;
    case "cancel": wizard.cancel(); break;
    case "tier": wizard.setTier(String(arg)); break;
    case "reset": wizard.reset(); break;
    case "details": return wizard.details();
    case "copy": clipboard.writeText(wizard.details()); return true;
    case "license": {
      const url = String(arg || "");
      if (url.startsWith("https://huggingface.co/")) openExternal(url);
      break;
    }
    case "adopt-existing": {
      // by index into the list the wizard found itself, never a path from the page
      const found = comfyui.findExisting(os.homedir())[Number(arg)];
      if (found) return adopt(found);
      break;
    }
    case "adopt-folder": {
      const dir = await pickFolder("Choose your ComfyUI folder");
      if (!dir) break;
      const found = comfyui.inspectFolder(dir);
      if (!found) return { error: "That folder does not look like ComfyUI. Choose the folder that holds ComfyUI's main.py or its venv." };
      return adopt(found);
    }
    case "adopt-weights": {
      const dir = await pickFolder("Choose a folder with model files");
      if (dir) wizard.adoptWeights(dir);
      break;
    }
    case "finish":
      if (wizard.launchTarget()) boot();
      break;
    default:
      return null;
  }
  return wizard.view();
}

// Adopting needs a Python that can run server.py: check it imports aiohttp first.
async function adopt(found) {
  try {
    await runCmd(found.python, ["-c", "import aiohttp"]);
  } catch (e) {
    return { error: `The Python in ${found.dir} cannot run SUTDio (it lacks aiohttp). ` +
                    "Install it there, or let setup install its own copy." };
  }
  wizard.adoptComfy(found);
  return wizard.view();
}

// ------------------------------------------------------------------ update check
// The only outbound call in the app besides ComfyUI, so it is opt-in: it runs only when
// config.json sets "updateCheck": true. It starts after the UI is up, never blocks or
// delays startup, and every failure is silent. The selection lives in update.js (tested).
// It uses the releases list endpoint: /releases/latest ignores prereleases, which is all
// this project ships during the beta line.
const RELEASES_API = "https://api.github.com/repos/PyaesoneP/SUTDio/releases?per_page=30";
let updateChecked = false;

async function checkForUpdate() {
  if (updateChecked || readConfig().updateCheck !== true) return;
  updateChecked = true; // one question per app run, whatever the answer
  try {
    const res = await fetch(RELEASES_API, {
      headers: { "user-agent": "SUTDio-desktop", accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return;
    const best = pickLatest(await res.json(), app.getVersion());
    if (!best) return;
    const note = new Notification({
      title: `SUTDio ${best.tag} is available`,
      body: `You have ${app.getVersion()}. Click to open the release page.`,
    });
    note.on("click", () => { if (best.url) openExternal(best.url); });
    note.show();
  } catch {
    /* no news is fine */
  }
}

// --------------------------------------------------------------------------- app
app.setAppUserModelId("com.sutdio.desktop"); // taskbar identity on Windows
if (!app.requestSingleInstanceLock()) {
  app.quit(); // a second launch just focuses the first window, like the server's re-launch
} else {
  app.on("second-instance", showWin);
  app.on("window-all-closed", () => {
    if (!tray) app.quit(); // with no tray (some Linux sessions) there is nothing to come back to
  });
  app.on("before-quit", () => {
    quitting = true;
    if (wizard) wizard.cancel(); // stops a running uv or download; the state file keeps the progress
    stopServer(); // never leave an orphan server holding the port
  });
  ipcMain.on("retry", (e) => {
    if (!fromShellPage(e)) return;
    stopServer();
    boot();
  });
  ipcMain.on("open-setup", (e) => { if (fromShellPage(e)) showWizard(); });
  ipcMain.handle("wizard", (e, action, arg) => (fromShellPage(e) ? wizardAction(action, arg) : null));
  ipcMain.handle("models", (e, action, arg) => (library && fromApp(e) ? modelsAction(action, arg) : null));
  app.whenReady().then(async () => {
    createTray();
    // the port is settled before the window exists, because the window's preload is told it
    const p = resolvePort();
    if (!p.error) port = p.port;
    createWindow();
    wizard = new Wizard({
      stateDir: app.getPath("userData"),
      emit: (event, payload) => {
        if (win && win.webContents.getURL().startsWith("file:")) win.webContents.send("wizard-event", event, payload);
      },
    });
    library = new Library({ wizard, comfyDir, emit: modelsEvent });
    if (p.error) return showError("bad-config", p.error);
    if (needsSetup() && !(await probe())) showWizard(); // a server already up means someone set it up by hand
    else boot();
  });
}
