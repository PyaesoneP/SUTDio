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
  <a href="https://github.com/PyaesoneP/SUTDio/blob/main/CHANGELOG.md"><img src="https://img.shields.io/badge/status-v0.2.0--beta.2%20pre--release-orange" alt="Status: v0.2.0-beta.2 pre-release" /></a>
  <img src="https://img.shields.io/badge/python-3.12%2B-blue" alt="Python 3.12+" />
  <img src="https://img.shields.io/badge/platform-Linux%20%C2%B7%20macOS%20%C2%B7%20Windows-lightgrey" alt="Platform: Linux / macOS / Windows" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-lightgrey" alt="License: Apache 2.0" /></a>
  <a href="https://github.com/PyaesoneP/SUTDio/stargazers"><img src="https://img.shields.io/github/stars/PyaesoneP/SUTDio?style=flat-square" alt="Stars" /></a>
</p>

SUTDio is a local web frontend for [MiniMax H3](https://github.com/MiniMax-AI/MiniMax-H3-Image) in ComfyUI. It covers text to image, image to image, multi-reference edits and video in one window laid out like a macOS app: modes and library on the left, results in the middle with a floating prompt composer, and settings in an inspector on the right.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/window-dark.webp">
  <img src="docs/screenshots/window-light.webp" width="100%" alt="SUTDio window: modes and library in the sidebar, a grid of results with the prompt composer at the bottom, and Canvas, Sampling, Models and Output settings in the inspector">
</picture>

The public page lives in [`site/`](site/) and publishes to [pyaesonep.github.io/SUTDio](https://pyaesonep.github.io/SUTDio/): the download, the install guide and the known-issues list. It is plain HTML, CSS and one small script, built with `node site/scripts/build-site.mjs` and deployed by GitHub Pages.

## System requirements

- **A working ComfyUI install** with MiniMax H3 support: the H3 Studio custom nodes (`H3StudioModels` / `H3StudioGenerate` / `H3StudioEdit` / `H3StudioRender`) **or** the official standalone-checkpoint path (`h3_image` diffusion checkpoint + `CLIPLoader` with type `minimax` + image VAE). Default location: `~/comfyui` (override with `--comfy-dir`).
- **A MiniMax H3 diffusion model** for the selected mode (plus its text encoder and VAE); video also needs the video VAE and an audio VAE. Model/LoRA choices are read live from ComfyUI, so anything ComfyUI already loads will appear.
- **Any desktop OS**: Linux, macOS or Windows 10/11. The Stop ComfyUI button uses `lsof` on POSIX and the built-in `netstat` on Windows; everything else works without them.
- **Python 3.12+** with `aiohttp`. In practice ComfyUI's own venv (`~/comfyui/repo/venv/bin/python`, or `%USERPROFILE%\comfyui\repo\venv\Scripts\python.exe` on Windows), which `run.sh` and `run.bat` exec by default. Any interpreter with `aiohttp` works via `COMFY_PY`.
- **A modern browser** with WebSocket support (any current Chrome/Firefox/Safari), on the same host as ComfyUI.
- **RAM/VRAM** sufficient for the model you load, plus disk space for outputs under ComfyUI's output directory.

Nothing else to install: the UI, prompt builder and proxy are served by the one `server.py` process, and `run.sh` needs no extra dependencies.

## Quick start

```sh
./run.sh          # Linux / macOS
run.bat           # Windows
# the browser opens on http://127.0.0.1:8190
```

Both entry points exec ComfyUI's own venv Python (which already has `aiohttp`), so nothing needs installing; `run.bat` prefers `%USERPROFILE%\comfyui\repo\venv\Scripts\python.exe` or `COMFY_PY` and falls back to the `py -3` launcher. The server opens your default browser on start and launches again as a no-op that re-opens the tab; `--no-browser` suppresses opening. If ComfyUI is not running, the composer and the toolbar's connection popover show a **Start ComfyUI** button (runs `~/comfyui/launch.sh`, or launches `repo/venv/bin/python main.py …` when no `launch.sh` exists; on Windows it tries `launch.bat`, then the portable `python_embeded` layout, then `repo\venv\Scripts\python.exe`). **Stop ComfyUI** (with a confirm dialog) terminates the ComfyUI process listening on the configured port; **Free VRAM** unloads models.

| Flag | Default | Meaning |
|---|---|---|
| `--port` | `8190` | Port SUTDio is served on |
| `--comfy` | `http://127.0.0.1:8188` | ComfyUI URL SUTDio proxies |
| `--comfy-dir` | `~/comfyui` | Folder with `launch.sh` (used by the Start/Stop buttons) |
| `--log` | `./runs.jsonl` | Where run records are appended |
| `--no-browser` | off | Do not open the default browser on start |

`COMFY_PY` overrides the Python used by `run.sh`. Example: `./run.sh --log ~/iDea/working/h3_studio/runs.jsonl`.

## Desktop app

The same window without a browser: on Windows, `SUTDio.exe` starts the server, waits for it to be ready, and shows the served UI. Closing the window hides it to the tray so renders finish in the background; Quit in the tray stops the server it started. The installer is built by CI from the release tag (`SUTDio-Setup-<version>.exe`), installs one-click per user without admin, and is unsigned for the pilot, so expect SmartScreen's first-run warning. The shell finds Python exactly like `run.bat`, honors `--port` and `%APPDATA%\SUTDio\config.json`, and runs no Python of its own. Building and settings: [`desktop/README.md`](desktop/README.md).

## Modes

| Tab | ComfyUI graph |
|---|---|
| Text to Image | H3 Models → H3 LoRA chain → H3 Text to Image → H3 Render Image → Save / Preview (or the official standalone-checkpoint path: `UNETLoader`/`CLIPLoader`/`VAELoader` → `MiniMaxH3ImageConditioning` → `KSampler` → tiled `VAEDecodeTiled`) |
| Image to Image | same, with H3 Image Edit and `<Picture 1>` |
| Multi-image | H3 Image Edit with up to 8 extra references (`references.reference_image_N`) |
| Video | `UNETLoader`/GGUF → LoRAs → optional sigma shift → `MiniMaxH3ImageToVideo` (text / first / first+last) or `MiniMaxH3ReferenceToVideo` (images, videos with their soundtrack, audio) → keyframe guides (`MiniMaxH3AddGuide`) → `SamplerCustomAdvanced` → video + audio `VAEDecode` → `CreateVideo` → `SaveVideo` |

The image modes follow the official MiniMax H3-Image checkpoint (`h3_image` in the model filename) with a dedicated core-node graph path (tiled VAE decode); other checkpoints use the H3 Studio custom nodes (`H3StudioModels` / `H3StudioGenerate` / `H3StudioEdit` / `H3StudioRender`). Option lists (models, LoRAs, samplers, schedulers, aspect ratios) are read live from ComfyUI `/object_info`.

FLUX.2 Klein 4B (FP8 distilled) is supported for Text to Image, Image to Image and Multi-image (up to four pictures), and the setup wizard offers it on cards from 4 GB of VRAM, marked as slow or experimental on the smallest ones. MiniMax H3 stays the default where it fits. The prompt builder writes prompts in the style of whichever model is selected. If you renamed the checkpoint, pick its model in the prompt box.

MOSS-Image is supported too, and is the best of the three at words and layout. Besides the three image modes it has a layout editor, an Expand button that writes a detailed prompt from a short idea, and a way to follow the depth of a picture. The setup wizard does not install it yet; [docs/usage.md](docs/usage.md#moss-image) lists the files.

## Features

- **Prompt builder** (Text to Image and the edit modes): a sheet of short numbered steps with a live preview, following the official H3-Image writing guides. Phrase chips under each step add common wording in one click (framing, light, exclusions, what stays unchanged). Text to Image: kind of image → subject → framing → words in the image (or none) → light and look → what to leave out and the shape (optionally synced to Canvas). Editing: one card per picture saying what it shows and what happens to it (keep as is, keep but change, borrow a property, loose inspiration), then the result, anything new to add (where it goes, its size against something in the picture, how it takes the scene's light) and what changes. Examples load from the preview column; runs logged from the builder carry `prompt_source: "builder"` in `runs.jsonl`.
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

The Models window in the desktop app downloads and deletes models.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/models-dark.webp">
  <img src="docs/screenshots/models-light.webp" width="60%" alt="Models window: FLUX.2 Klein on this computer with a Delete button, and MiniMax H3 sets available to download with their sizes">
</picture>

<sub>Screenshots follow your light or dark theme. The results shown are the renders from the website's gallery.</sub>

## Documentation

- [`docs/usage.md`](docs/usage.md): full walkthrough: the window, modes, prompt builder, video modes, keyframe guides, gallery, persistence, keyboard
- [`docs/architecture.md`](docs/architecture.md): how it works: aiohttp proxy, client-side graph builders, run lifecycle, files
- [`docs/runs-log.md`](docs/runs-log.md): the `runs.jsonl` AI-use record schema
- [`desktop/README.md`](desktop/README.md): the Windows desktop shell: running from a checkout, `config.json`, building the installer
- [`docs/prompt-notes-flux2.md`](docs/prompt-notes-flux2.md): our notes on writing FLUX.2 Klein prompts, with links to Black Forest Labs' own pages
- [`docs/prompt-guide-t2i.md`](docs/prompt-guide-t2i.md) · [`docs/prompt-guide-edit.md`](docs/prompt-guide-edit.md): vendored official MiniMax H3-Image prompt-writing guides (MIT © MiniMax), also readable via the builder's Guide button

## Status & notes

Pre-release (v0.2.0-beta.1, draft). The video path has not been exercised by any logged run yet. `runs.jsonl` is git-ignored on purpose: it contains prompts, inputs and outputs. SUTDio is open-source under the [Apache License 2.0](LICENSE), except the vendored official guides (`docs/prompt-guide-t2i.md` and `docs/prompt-guide-edit.md`), which remain MIT © MiniMax.
