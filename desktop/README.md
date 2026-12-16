# SUTDio desktop shell (Electron)

A native window for the local SUTDio server. The shell starts `server.py` with a Python it
finds on the machine (nothing is bundled), waits for `http://127.0.0.1:<port>/` to answer,
then shows the served UI. Closing the window hides it so queued renders finish; **Quit SUTDio**
in the tray stops the server it started and exits (one you started elsewhere, say via `run.sh`,
keeps running).

## Run from a checkout

```sh
cd desktop
npm install
npm start
```

The shell needs the repo checkout layout (`server.py` sits one folder up). It uses the same
interpreter discovery as `run.sh` and `run.bat`: `COMFY_PY`, then the ComfyUI repo venv at
`~/comfyui/repo/venv`, then the `py -3` launcher (`python3` on POSIX). If the port already
serves SUTDio, the shell attaches to that server instead of spawning one.

## Settings

`config.json` next to the run log (on Windows: `%APPDATA%\SUTDio\config.json`):

```json
{ "port": 8190, "updateCheck": false }
```

- `port`: the port for the server and the window. `--port` on the command line wins over it.
- `updateCheck`: when `true`, the shell asks GitHub Releases once per launch (after the
  window is up) whether a newer version exists, and offers it as a notification. Off by
  default; it never blocks startup and stays silent on any failure. Nothing else in the app
  makes an outbound call beyond ComfyUI.
- The desktop run log lives at `%APPDATA%\SUTDio\runs.jsonl`, in app data rather than the
  install folder, so it survives upgrades and an uninstall that keeps the student's records.
  Browser runs keep logging to the repo folder.

## Build the installer

```sh
npm run dist
```

That produces `dist/SUTDio-Setup-<version>.exe`: one-click, per-user NSIS. The default
folder is `%LOCALAPPDATA%\Programs\sutdio-desktop` (electron-builder names it for the
package, not the product), no admin. It is unsigned, so SmartScreen shows an
"unknown publisher" warning on first run: **More info**, then **Run anyway** proceeds.
The version comes
from `package.json`, which the release CI sets from the git tag. Building the Windows
installer on Linux or macOS needs wine (for the exe icon edit and the NSIS stub); the
release CI builds it on a Windows runner without that dependency.

## Icons

`build/` holds `icon.ico`, `icon.png` and `tray-icon.png`, generated from `assets/*.svg`:

```sh
npm run icons
```

Regenerate and commit them whenever the brand SVGs change.
