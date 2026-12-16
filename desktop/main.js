// SUTDio desktop shell. Starts the local Python server, opens the served UI in one
// window, and lives in the tray. Closing the window hides it so queued renders keep
// running; Quit stops the server it started and exits. No other native surface.
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, shell, nativeImage } = require("electron");
const { spawn, execFile } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { resolveInterpreter } = require("./interpreters");
const { pickLatest } = require("./update.js");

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

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), "utf8"));
  } catch {
    return {};
  }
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
// the ComfyUI repo venv (repo/venv), then py -3 or python3. A missing aiohttp
// surfaces as the child's stderr tail on the error page.
function interpreter() {
  return resolveInterpreter(process.platform, os.homedir(), process.env, (p) => fs.existsSync(p));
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

function savedBounds() {
  try {
    return JSON.parse(fs.readFileSync(boundsPath(), "utf8"));
  } catch {
    return {};
  }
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
    minWidth: 900, minHeight: 600, // the UI breaks below about 680px
    title: "SUTDio",
    icon: path.join(BUILD, ON_WINDOWS ? "icon.ico" : "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      // The preload exposes only Retry. The shell pages call it; it loads on the
      // served UI too, which never calls it.
      sandbox: true, contextIsolation: true, nodeIntegration: false,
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
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(origin())) {
      e.preventDefault();
      openExternal(url);
    }
  });
  win.webContents.on("did-fail-load", (e, code, desc, url, isMainFrame) => {
    // the server went away under an open UI: fall back to the wait page and bring it back
    // (-3 is ERR_ABORTED: an interrupted navigation, not a dead server)
    if (isMainFrame && !quitting && code !== -3 && url.startsWith(origin() + "/")) boot();
  });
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

function openUI() {
  if (win) win.loadURL(`${origin()}/`);
  checkForUpdate(); // off by default, async, and cannot delay the line above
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
    { type: "separator" },
    { label: "Quit SUTDio", click: () => app.quit() },
  ]));
  tray.on("click", showWin);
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
    stopServer(); // never leave an orphan server holding the port
  });
  ipcMain.on("retry", () => {
    stopServer();
    boot();
  });
  app.whenReady().then(() => {
    createTray();
    createWindow();
    const p = resolvePort();
    if (p.error) showError("bad-config", p.error);
    else {
      port = p.port;
      boot();
    }
  });
}
