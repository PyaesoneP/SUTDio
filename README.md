<p align="center">
  <a href="https://github.com/PyaesoneP/SUTDio"><img src="assets/sutdio-logo.svg" width="260" alt="SUTDio logo" /></a>
</p>

# SUTDio

<p align="center">
  <em>Free, local image generation for SUTD students</em>
</p>

<p align="center">
  <sub>Built by a SUTD student</sub>
</p>

<p align="center">
  <a href="https://github.com/PyaesoneP/SUTDio/blob/main/CHANGELOG.md"><img src="https://img.shields.io/badge/status-v0.5.0--beta.1%20pre--release-orange" alt="Status: v0.5.0-beta.1 pre-release" /></a>
  <img src="https://img.shields.io/badge/python-3.12%2B-blue" alt="Python 3.12+" />
  <img src="https://img.shields.io/badge/platform-Linux%20%C2%B7%20macOS%20%C2%B7%20Windows-lightgrey" alt="Platform: Linux / macOS / Windows" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-lightgrey" alt="License: Apache 2.0" /></a>
  <a href="https://github.com/PyaesoneP/SUTDio/stargazers"><img src="https://img.shields.io/github/stars/PyaesoneP/SUTDio?style=flat-square" alt="Stars" /></a>
</p>

SUTDio makes images and video on your own computer, with no account and nothing uploaded. It is a frontend for ComfyUI that runs [MiniMax H3](https://github.com/MiniMax-AI/MiniMax-H3-Image), FLUX.2 Klein and MOSS-Image. It covers text to image, image to image, multi-reference edits and video in one window laid out like a macOS app: modes and library on the left, results in the middle with a floating prompt composer, and settings in an inspector on the right.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/window-dark.webp">
  <img src="docs/screenshots/window-light.webp" width="100%" alt="SUTDio window: modes and library in the sidebar, a grid of results with the prompt composer at the bottom, and Canvas, Sampling, Models and Output settings in the inspector">
</picture>

The public page lives in [`site/`](site/) and publishes to [pyaesonep.github.io/SUTDio](https://pyaesonep.github.io/SUTDio/): the download, the install guide and the known-issues list. It is plain HTML, CSS and one small script, built with `node site/scripts/build-site.mjs` and deployed by GitHub Pages.

## Models

| Model | Good for | Download | Runs on |
|---|---|---|---|
| MiniMax H3 Image | The default. Detailed pictures up to 16 MP, and edits | 29 to 49 GB | 8 GB of VRAM with 32 GB of RAM, or a 24 GB card |
| FLUX.2 Klein 4B | Smaller and faster: pictures and edits at about 1 MP | 12.5 GB | 8 GB of VRAM with 16 GB of RAM. 6 GB cards may be slow; 4 GB cards and 8 GB of RAM are experimental |
| MOSS-Image | Words and layout: posters, notices, infographics | 14.4 GB | Tested on a 12 GB card |
| MiniMax H3 Video | Video with sound | 37.5 GB, plus 16 GB for References | Lightly tested, on a 12 GB card with 32 GB of RAM |

You need an NVIDIA GPU for the models the app offers. The figures for FLUX.2 on smaller cards come from a simulation on a 12 GB card, not from real 4, 6 or 8 GB hardware: see [`docs/hardware-qa.md`](docs/hardware-qa.md). Weights are never part of this repo or the installer. The desktop app downloads them when you ask, from the official Hugging Face repositories.

## System requirements

**Desktop app (Windows):** Windows 10 or later, an NVIDIA GPU, and disk space for the model you choose. The setup wizard installs the rest. If you already have ComfyUI, you can use that instead.

**From source (Linux, macOS, Windows):**

- **ComfyUI**, recent enough to have the nodes for your model (0.46 or newer for reference videos). Default location: `~/comfyui` (override with `--comfy-dir`).
- **Model files** in ComfyUI's `models` folder. The menus are read live from ComfyUI.
- **Python 3.12+** with `aiohttp`. ComfyUI's own venv has both, and `run.sh` and `run.bat` use it by default (`~/comfyui/repo/venv`). Set `COMFY_PY` to use another.
- **A current browser** on the same computer.

## Quick start

```sh
./run.sh          # Linux / macOS
run.bat           # Windows
# the browser opens on http://127.0.0.1:8190
```

Nothing needs installing: both scripts use the Python that comes with ComfyUI, which already has `aiohttp`. Running one again reopens the tab. Add `--no-browser` to start without opening it.

If ComfyUI is not running, press **Start ComfyUI** in the window. **Stop ComfyUI** ends it after asking, and **Free VRAM** unloads its models.

<details>
<summary>How it finds Python and ComfyUI</summary>

- `run.bat` uses `COMFY_PY` or `%USERPROFILE%\comfyui\repo\venv\Scripts\python.exe`, then falls back to `py -3`.
- **Start ComfyUI** runs `~/comfyui/launch.sh`, or `repo/venv/bin/python main.py` when there is no `launch.sh`. On Windows it tries `launch.bat`, then the portable `python_embeded` layout. It also recognises the setup wizard's layout.

</details>

| Flag | Default | Meaning |
|---|---|---|
| `--port` | `8190` | Port SUTDio is served on |
| `--comfy` | `http://127.0.0.1:8188` | ComfyUI URL SUTDio proxies |
| `--comfy-dir` | `~/comfyui` | Folder with `launch.sh` (used by the Start/Stop buttons) |
| `--log` | `./runs.jsonl` | Where run records are appended |
| `--no-browser` | off | Do not open the default browser on start |

`COMFY_PY` overrides the Python used by `run.sh`. Example: `./run.sh --log ~/your-project/runs.jsonl`.

## Desktop app

`SUTDio.exe` is the same window without a browser.

- **Setup wizard.** If it finds no usable Python, the app offers to install a private Python, PyTorch and ComfyUI into your user profile, with no admin rights. It then suggests a model for your GPU and RAM, shows the size before downloading, and makes a small test image.
- **Models.** Open **Models** in the sidebar to download or delete models. See [Downloading and deleting models](docs/usage.md#downloading-and-deleting-models).
- **Tray.** Closing the window hides it so renders finish in the background. **Quit SUTDio** in the tray stops the server it started.

CI builds the installer from the release tag (`SUTDio-Setup-<version>.exe`). It installs per user and is unsigned for the pilot, so expect a SmartScreen warning the first time.

Building and settings: [`desktop/README.md`](desktop/README.md). Step-by-step help for students: the [install guide](https://pyaesonep.github.io/SUTDio/install.html) and [known issues](https://pyaesonep.github.io/SUTDio/known-issues.html).

## Modes

| Mode | MiniMax H3 | FLUX.2 Klein | MOSS-Image |
|---|---|---|---|
| Text to Image | yes | yes | yes, with a layout editor and Follow a Picture |
| Image to Image | yes | yes | yes |
| Multi-image | up to 9 pictures | up to 4 | up to 4 |
| Video | yes | no | no |

Pick the model in the prompt box. Each mode remembers its own choice. If you renamed a checkpoint, pick its model there and then its file under **Models & LoRAs**. The ComfyUI graph behind each mode is described in [`docs/architecture.md`](docs/architecture.md#client-staticappjs).

## Features

- **Prompt builder** (every mode): a sheet of short numbered steps with a live preview. It writes in the style of the selected model, following the official writing guides for MiniMax H3. Phrase chips under each step add common wording in one click (framing, light, exclusions, what stays unchanged). Text to Image: kind of image → subject → framing → words in the image (or none) → light and look → what to leave out and the shape (optionally synced to Canvas). Editing: one card per picture saying what it shows and what happens to it (keep as is, keep but change, borrow a property, loose inspiration), then the result, anything new to add (where it goes, its size against something in the picture, how it takes the scene's light) and what changes. Video: shots with framing, camera moves and speech, then sounds and music; References adds a card per picture, clip and sound saying what it is for. Examples load from the preview column; runs logged from the builder carry `prompt_source: "builder"` in `runs.jsonl`.
- **Expand**: turns a short idea into a detailed prompt with a language model on your own computer, for H3 (pictures and edits) and MOSS-Image (Text to Image). You read and change the result before generating. It needs a 7.3 GB text model, which MOSS-Image already includes. See [Expand](docs/usage.md#expand).
- **Keyframe guides** (video): image or audio anchors at any frame (negative indices count from the end), wired into the conditioning chain.
- **Results gallery**: a Library list in the sidebar (All / Images / Videos / Failed) with counts, search (seed, prompt, run id), multi-select with bulk download / send-to-Edit / remove, lightbox, drag any result into any drop zone, paste images with Ctrl+V, and **↺ Settings** to restore a run's full settings.
- **Run logging**: every finished or failed run is appended to `runs.jsonl` with its prompt, inputs, outputs, settings and full API graph, an AI-use record. Point it at a project with `--log`.
- **API JSON**: shows or downloads the exact graph for the current seed, so a run can be repeated from a script.
- **Theme** (system / light / dark), per-mode form persistence (`localStorage`), keyboard shortcuts (Ctrl/Cmd+Enter to generate, Escape to close, arrows in the lightbox).

## Screenshots

The prompt builder turns a few short steps into a full prompt in the official guide's order. Phrase chips add common wording in one click.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/builder-dark.webp">
  <img src="docs/screenshots/builder-light.webp" width="100%" alt="Prompt Builder sheet with a subject filled in, framing and light phrase chips selected, and the assembled prompt in the preview column">
</picture>

Video with references: pictures, videos and audio go into the composer, and duration, size and keyframe guides sit in the inspector.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/video-dark.webp">
  <img src="docs/screenshots/video-light.webp" width="100%" alt="Video mode with two reference pictures in the composer and Canvas & Duration and References settings in the inspector">
</picture>

The Models page in the desktop app downloads and deletes models.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/models-dark.webp">
  <img src="docs/screenshots/models-light.webp" width="100%" alt="Models page: FLUX.2 Klein on this computer with a Delete button, and MiniMax H3 sets available to download with their sizes">
</picture>

<sub>Screenshots follow your light or dark theme. The results shown are the renders from the website's gallery.</sub>

## Documentation

- [`docs/usage.md`](docs/usage.md): full walkthrough: the window, modes, prompt builder, video modes, keyframe guides, gallery, persistence, keyboard
- [`docs/architecture.md`](docs/architecture.md): how it works: aiohttp proxy, client-side graph builders, run lifecycle, files
- [`docs/runs-log.md`](docs/runs-log.md): the `runs.jsonl` AI-use record schema
- [`desktop/README.md`](desktop/README.md): the Windows desktop shell: running from a checkout, `config.json`, building the installer
- [`docs/prompt-notes-flux2.md`](docs/prompt-notes-flux2.md): our notes on writing FLUX.2 Klein prompts, with links to Black Forest Labs' own pages
- [`docs/prompt-notes-moss.md`](docs/prompt-notes-moss.md): our notes on writing MOSS-Image prompts
- [`docs/prompt-notes-video.md`](docs/prompt-notes-video.md): our notes on writing MiniMax H3 video prompts, with links to MiniMax's own guides
- [`docs/hardware-qa.md`](docs/hardware-qa.md): what was measured, on which hardware, and what is still untested
- [`docs/wizard-spec.md`](docs/wizard-spec.md): how the setup wizard works and which models it suggests
- [`docs/prompt-guide-t2i.md`](docs/prompt-guide-t2i.md) · [`docs/prompt-guide-edit.md`](docs/prompt-guide-edit.md): vendored official MiniMax H3-Image prompt-writing guides (MIT © MiniMax), also readable via the builder's Guide button

## Status & notes

Pre-release. The current version is v0.5.0-beta.1; see [`CHANGELOG.md`](CHANGELOG.md). Video has had much less testing than the image modes. `runs.jsonl` is git-ignored on purpose: it contains prompts, inputs and outputs. SUTDio is open-source under the [Apache License 2.0](LICENSE), except the vendored official guides (`docs/prompt-guide-t2i.md` and `docs/prompt-guide-edit.md`), which remain MIT © MiniMax.
