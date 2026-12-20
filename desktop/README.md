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

## First run: the setup wizard

On a machine where the shell finds no usable Python (no `COMFY_PY`, no `~/comfyui/repo/venv`),
it opens the setup wizard instead of an error. **Start setup** installs uv, a private Python
3.12, a venv, PyTorch and a pinned ComfyUI into `%LOCALAPPDATA%\SUTDio`, with no admin rights
and nothing added to PATH. The student then picks a model (the wizard recommends one from the
detected GPU, VRAM and RAM, with the download size shown first), and a small test image
confirms it works before the app opens. The tray's **Run setup** reopens it later.

Every download is pinned by version and SHA256 and refused unless it comes from the hosts in
`wizard/download.js`. Closing the window or quitting mid-step is safe: progress lives in
`%APPDATA%\SUTDio\wizard.json` and the next launch resumes. Delete that file to start over;
downloaded files are kept and checked again rather than fetched twice. Under **Advanced** a
student can use an existing ComfyUI as it is, or point at a folder of model files they already
have. Files that match a pinned checksum are used where they are, through ComfyUI's
`extra_model_paths.yaml`; nothing is copied, and the folder can be read-only. Setup then offers
the set with the least left to download. Design and scope: [`docs/wizard-spec.md`](../docs/wizard-spec.md).

To bump a pin, edit `wizard/pins.json` or `wizard/models.json` with the new version and the
SHA256 the upstream release or Hugging Face lists for it; `npm test` checks that every pin is
complete and on the allowlist.

## Models

**Models** in the app's sidebar or the tray menu opens a page in the same window (`static/app.js`):
every set in `wizard/models.json`, with Download, Pause and Delete. It uses the models folder of the
ComfyUI the app runs. A set marked `"setup": false` is offered here but not by the setup wizard.

## Settings

`config.json` next to the run log (on Windows: `%APPDATA%\SUTDio\config.json`):

```json
{ "port": 8190, "updateCheck": false }
```

- `port`: the port for the server and the window. `--port` on the command line wins over it.
- `updateCheck`: when `true`, the shell asks GitHub Releases once per launch (after the
  window is up) whether a newer version exists, and offers it as a notification. Off by
  default; it never blocks startup and stays silent on any failure. The only other
  outbound calls are downloads a student starts in the setup wizard or on the Models page.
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
