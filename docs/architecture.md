# SUTDio: architecture

One process, two halves: an aiohttp server that serves the UI and proxies ComfyUI, and a single-page client that builds ComfyUI API graphs and renders results. There is no build step. Everything is plain HTML/JS/CSS served by the server.

```
┌─────────────────┐        ┌─────────────────────────────┐        ┌──────────────┐
│  Browser        │  GET   │  server.py (aiohttp)        │  HTTP  │              │
│  static/        │◄───────►│  :8190                     │◄──────►│  ComfyUI     │
│  app.js         │  proxy │  (/comfy/*, /comfy/ws)      │        │  :8188       │
│                 │        │  static/, docs/            │        │              │
│                 │  POST  │  /api/log, /api/start-comfy │        └──────────────┘
│                 │───────►│        /api/stop-comfy
└─────────────────┘        └─────────────────────────────┘
        │                              │
        │  localStorage (h3studio.*)   │  runs.jsonl (AI-use log)
        ▼                              ▼
```

## Server (`server.py`)

Thin reverse proxy + small API. Binds `127.0.0.1` only.

| Route | Handler | Notes |
|---|---|---|
| `GET /` | `index.html` | the single page |
| `/static/*` | static files | sent with `Cache-Control: no-cache` (as are `/` and `/docs/*`), so the browser revalidates by ETag and an updated UI is never shown from a stale cache; `docs/` is served from the same checkout |
| `/docs/*` | static files | the vendored prompt guides (and any other docs) shown by the builder's Guide button |
| `GET /comfy/ws` | websocket proxy | forwards `/ws?clientId=…` with the query string preserved; binary frames (type 1 PNG, type 2 JPEG) stream straight through and drive the live preview |
| `* /comfy/{tail}` | HTTP proxy | any method and body, streamed in chunks; drops browser-only headers (Host, Origin, Referer, Content-Length, Accept-Encoding…); preserves only Content-Type/Disposition/Cache-Control and the range headers video playback needs on the way back; 502 when ComfyUI is down; 499 when the browser goes away mid-stream |
| `POST /api/log` | `log_run` | appends one JSON line (adds a local timestamp) to `--log`; creates parent directories |
| `POST /api/start-comfy` | `start_comfy` | spawns the first launch candidate in `--comfy-dir`: POSIX `launch.sh`; Windows `launch.bat`, then the ComfyUI_windows_portable layout (`python_embeded/python.exe -s ComfyUI/main.py`), then the repo venv; the venv fallback runs `main.py --disable-pinned-memory --fp16-intermediates --fast-disk --port <port>`. Output is appended to `<comfy-dir>/comfyui.log` and the child is detached from the server's console (`start_new_session` on POSIX; `CREATE_NO_WINDOW` + `CREATE_NEW_PROCESS_GROUP` on Windows, so no console window opens, even through a venv's launcher `python.exe`) |
| `POST /api/stop-comfy` | `stop_comfy` | finds the listeners on `<port>` (`lsof -sTCP:LISTEN` on POSIX, `netstat -ano -p tcp` LISTENING rows on Windows, so connected clients are never touched; never the server's own or its parent's PID), then SIGTERM each; Windows uses `taskkill /PID <pid> /T /F` because it has no SIGTERM handler to signal, so the stop there is a tree-wide hard stop. 404 when nothing listens; 403 when a PID is not ours to kill |

`client_max_size` is 4 GB so large images pass through. `run.sh` / `run.bat` exec ComfyUI's venv Python (default `~/comfyui/repo/venv/bin/python`, Windows `Scripts\python.exe`; override with `COMFY_PY`). There is no separate dependency list. On start the server opens the default browser at its own URL (`--no-browser` suppresses it); if the port already serves SUTDio it opens the browser and exits, and a foreign port occupant gets a clear startup error instead of a bind traceback.

## Client (`static/app.js`)

The whole UI in one file. Key pieces:

- **State**: a single `S` object: `mode`, `lists` (uploaded assets per slot group), `guides` (video keyframe anchors), `loras`, `bld` (prompt-builder drafts), `runs` (the gallery; the last 200 persisted, graphs stripped), `bands` (inspector groups open or closed), `panes` (sidebar/inspector hidden), `theme`, `promptSource`. All persisted under `localStorage` keys prefixed `h3studio.`.
- **Graph builders**: `buildImage()` and `buildVideo()` return a flat `{node: {class_type, inputs}}` API graph. Image paths include:
  - **Official standalone checkpoint** (model filename matches `/h3_image/i`): `UNETLoader` → `LoraLoaderModelOnly` chain → `CLIPLoader` (type `minimax`) → `VAELoader` → `MiniMaxH3ImageConditioning` (width/height + `images.image_N`) → `ConditioningZeroOut` → `KSampler` (CFG 1, any sampler, usually 6 steps) → `VAEDecodeTiled` (1024 tile / 64 temporal / 64 overlap) → `SaveImage`.
  - **H3 Studio custom nodes**: `H3StudioModels` (+ one `H3StudioLoRA` per LoRA, strengths 0/None skipped) → `H3StudioGenerate` (text → image) or `H3StudioEdit` (image → image; multi-reference passes `references.reference_image_N`) → `H3StudioRender` → `SaveImage` + `PreviewAny`.
  - **FLUX.2 Klein 4B**: a filename-matched image path using
    `UNETLoader`/`LoraLoaderModelOnly` → `CLIPLoader` (type `flux2`) →
    `CLIPTextEncode` (plus `ConditioningZeroOut` for distilled or an empty negative
    encoder for base) → `CFGGuider` → `SamplerCustomAdvanced` with `Flux2Scheduler`
    and `EmptyFlux2LatentImage` →
    `VAEDecode` → `SaveImage`. Distilled defaults are four steps and CFG 1; base
    defaults are twenty steps and CFG 5. Image to Image and Multi-image follow ComfyUI's
    Klein edit templates: each picture goes `LoadImage` → `ImageScaleToTotalPixels` (1 MP,
    steps of 32) → `VAEEncode`, then a `ReferenceLatent` on both the positive and the
    negative conditioning, chained in picture order. The scaling uses `lanczos` where the
    templates use `nearest-exact`, which aliases when a photo is reduced a lot.
    `pictureLimit()` caps Multi-image at four pictures and `pictureRef()` labels them
    "image 1" instead of `<Picture 1>`, both following BFL's documentation.
    The recommended FLUX.2 size is 1024x1024 (1 MP, 1:1): entering the profile from
    H3 sets `mp` to 1. The setup wizard recommends it where H3 does not fit, and offers it
    as an alternative on 8 to 16 GB cards where H3 does.
  - **MOSS-Image** (`buildMossImage()`): `UNETLoader` → LoRAs → `SkipLayerGuidanceDiTSimple` → `KSampler` with
    `CLIPLoader` (type `moss_image`) and the FLUX.2 VAE, following ComfyUI's official templates. `MOSS_TASKS` holds the
    settings per task. Text to Image encodes the prompt, or `mossLayoutPrompt()` when boxes exist, which writes the same
    JSON as ComfyUI's `MOSSImageLayoutPrompt` node. Edits add the edit LoRA and `TextEncodeMOSSImageEdit` for both
    prompts. Following a picture adds the control LoRA, `TemporalScoreRescaling`, `ModelSamplingAuraFlow` and
    `MOSSImageControl`, fed by `MoGeInference` → `MoGeRender` unless the file is already a map.
  - **Expand** (`expandPrompt()`, Text to Image with H3 or MOSS-Image, and H3's edit modes) queues its own small `TextGenerateV2` graph and
    puts the text in the prompt box. `EXPAND` holds each family's instructions and sampling. H3 finds the Qwen3.5 9B file
    with `expandEncoder()`, as its own text encoder cannot write text. The **Expand model** menu overrides it; the
    choice is stored once (`h3studio.expandModel`), not per mode, and is ignored while that file is missing. For H3 edits `expandInstructions()` sends the
    whole vendored `docs/prompt-guide-edit.md` without its provenance note, along with every picture at 1 MP.
  - **Model profile selector**: the composer's model menu sets an explicit profile
    and loads that model's installed checkpoint
    (Auto, MiniMax H3, FLUX.2 Klein 4B distilled, FLUX.2 Klein 4B base, MOSS-Image). `profileFamily()` groups them;
    FLUX.2 and MOSS-Image are the compact families that share the 1 MP default and the VAE. Auto
    keeps the filename-based detection above; an explicit profile lifts the
    filename filters, so a renamed adopted checkpoint, its text encoder and its
    VAE all show under whatever name they were saved as, and the graph follows
    the profile, not the filename. The prompt is never touched by a model or
    profile change, and neither are the pictures, so both carry over; each mode
    keeps its own saved draft and model.
  - **Video** is always the native node chain: `UNETLoader`/`UnetLoaderGGUF` → LoRA chain → optional `MiniMaxH3SigmaShift` → `CLIPLoader` → `VAELoader` (video + `VAEDecodeAudio`) → `MiniMaxH3ImageToVideo` (text / first / first+last) or `MiniMaxH3ReferenceToVideo` (images, videos with optional soundtrack, audio) → `MiniMaxH3AddGuide` chain per guide → `SamplerCustomAdvanced` (`RandomNoise` → `BasicGuider` → `KSamplerSelect` → `BasicScheduler`) → `VAEDecode` (+ `VAEDecodeAudio`) → `CreateVideo` → `SaveVideo`.
- **Validation**: runs through `check()` before queuing; prompt/model/mode-specific errors are surfaced and, for prompt-level failures, filtered from the API-error view (`formatNodeErrors`).
- **Queue & lifecycle**: `post('prompt', {prompt, client_id})` to ComfyUI; each batch index gets its own seed and graph. The websocket (`/comfy/ws?clientId=`) drives `status`, `execution_start`, `executing` (node name → progress), `progress`, `executed` (outputs merged into the run), `execution_success` / `execution_error` / `execution_interrupted`. Messages that arrive before ComfyUI has answered `/prompt` are held until the run is in the list. Every 3 s, unfinished runs are also looked up in `/queue`, then `/history/{prompt_id}`, which covers a page reload, a dropped socket and a ComfyUI restart; a run in neither place is marked as failed. Binary WS frames render a floating live preview.
- **Results & logging**: `finish()` toasts, fires `POST /api/log` with the record (see `docs/runs-log.md`) and re-renders the gallery. Result cards keep everything needed for ↺ Settings restore, send-to-Edit, bulk download and the lightbox.
- **Video** (`buildVideo()`): `MiniMaxH3ReferenceToVideo` for References, `MiniMaxH3ImageToVideo` for the rest.
    `fitsVideoType()` keeps the model menu to `ref2va` files for the first and `fl2va` files for the second.
    `refFrames()` brings reference clips to 24 fps, which H3 assumes without checking: `ConcatenateVideo` conforms
    every clip to the rate of the first, so one 24 fps frame goes in front and is dropped afterwards.
    That needs ComfyUI 0.46: older versions stop with an error, so `check()` refuses reference videos there. ComfyUI's
    `VideoFrameSample` is not used because it ignores a phone clip's rotation and cannot slow down a clip under 24 fps.
- **Builder**: `BLD_*` constants (types, ratios, relationships, examples) plus `assemblePrompt()`, which hands the draft to `writeH3Prompt()`, `writeFlux2Prompt()` or `writeMossPrompt()` depending on the selected model, or to `writeVideoPrompt()` in Video. References in Video keeps its own draft (`S.bld.ref`); its notes are stored by file, and `bldFollowTags()` rewrites `<Subject N>` tags in the draft when the numbering moves. Drafts are shared between them, except the main edit sentence (`target` for H3, `instruction` for the others). Parts of the sheet marked `data-family` show for the families listed there. The assembled draft is previewed live and can be replaced/appended to the prompt field, or logged with `prompt_source: "builder"`.

## Run lifecycle

```
build(seed) ──► POST /comfy/prompt ──► run {id, graph, restore}
                                        │
                 websocket ◄────────────┤  (status/executing/progress/executed/success|error|interrupted)
                                        │
                                 finish(run, status, error)
                                        │
                          POST /api/log  ──► runs.jsonl line (prompt, inputs, outputs, settings, full graph)
```

## Desktop shell (`desktop/`)

An Electron window around the served UI, nothing more. The shell spawns
`python server.py --no-browser --port <port> --log <userData>/runs.jsonl` with the same
interpreter discovery as `run.sh` and `run.bat` (`COMFY_PY`, the repo venv at
`~/comfyui/repo/venv`, then `py -3` or `python3`), polls `GET /`
for the `<title>SUTDio</title>` marker, and only then swaps its wait page for the UI. If the
port already serves SUTDio the shell attaches instead of spawning; if the child dies or the poll
times out, an in-window error page shows the reason and the server's stderr tail, with Retry.

Closing the window hides it (queued renders keep running); the tray's Quit stops the server
the shell started (`taskkill /T /F` on Windows, since `py.exe` owns a child `python.exe`) and
exits; a server the shell only attached to keeps running. A second
launch focuses the first window. External links open in the default browser. Settings live in
`config.json` (known keys: `port` and `updateCheck`; the command line `--port` wins) next to
the run log, on Windows under `%APPDATA%\SUTDio`. One opt-in outbound call: with
`"updateCheck": true` the shell queries the GitHub Releases list for the newest published
release, prereleases included, after the window is up and, when a release
is newer, shows a notification that opens the release page. It is off by default, never
delays startup, and every failure is silent. Icons under `desktop/build/` are generated from
`assets/` with `npm run icons`. The shell bundles no Python and no model weights. The only other downloads are the ones a
student starts in the setup wizard or on the Models page.

### Setup wizard (`desktop/wizard/`)

When the shell finds no way to run the server (no `COMFY_PY`, no repo venv, no finished setup)
it opens `wizard.html` instead of the error page. The plan is `docs/wizard-spec.md`; the code
is one module per phase, all free of Electron so the tests run under plain Node:

| Module | Job |
|---|---|
| `state.js` | `wizard.json` in userData: per-step status, pins, chosen model, last error. Written to a temp file and renamed, so a crash keeps the last good copy. A step left `running` reruns on the next launch. |
| `detect.js` | `nvidia-smi` (name, VRAM, driver), then CIM on Windows, `system_profiler` on macOS, `lspci` on Linux; RAM from `os.totalmem`, free disk from `statfs`. Maps to one of seven tier keys. A CIM `AdapterRAM` at the 4 GB ceiling is shown as "at least 4 GB". |
| `download.js` | The only downloader. HTTPS to allowlisted hosts, with host checks on every redirect and approved-repository checks for weight downloads; resumes `<file>.part` with a Range request; lands the file only after its pinned SHA256 matches. |
| `runtime.js` + `pins.json` | Pinned uv binary, `uv python install 3.12 --no-bin`, a venv with aiohttp, then PyTorch: the CUDA 13.0 build when the NVIDIA driver is 580 or newer, the CPU build otherwise. uv is told to use only its own Pythons, its own cache and PyPI, and to ignore user config. |
| `comfyui.js` | ComfyUI and ComfyUI-GGUF from pinned commit archives (a repin keeps `models/`, `output/`, `input/`, `user/`), their requirements with PyTorch held by a constraints file, then a detached headless start that must answer `/system_stats`. |
| `models.js` + `models.json` | H3 weight sets from `Comfy-Org/MiniMax-H3-Image` at a fixed revision, plus a pinned FLUX.2 Klein 4B set. Each file has size and SHA256. Each set lists the VRAM and RAM it needs; the first one the machine can run is the primary pick, with up to two alternatives. When the student already has part of a set, the one with the least left to download comes first. "I already have the model files" hashes a folder and lists the folders of the matches in `ComfyUI/extra_model_paths.yaml`, so ComfyUI reads them in place (no copy, no write access needed). |
| `smoke.js` | One 512px, 4-step image through the model profile's graph in `app.js` (tests check the node contracts), queued straight to ComfyUI. H3 and FLUX.2 profiles are covered without running weights in unit tests. |
| `library.js` | The model manager behind the app's Models page. `main.js` answers it only for the app's own page at `/`, not for a ComfyUI page opened under `/comfy`, and the delete question is a native dialog. Lists every set in `models.json`, including those marked `setup: false`, which setup never offers. Downloads through `models.js` under the wizard's lock. Deletes only a regular file inside the models folder with the manifest's name and size, never a link, a recognized own copy, or a file another complete set uses. |
| `index.js` | The driver the page talks to: runs steps in order, stops at a failure, resumes from the state file, and builds Copy details. |

Everything lands in `%LOCALAPPDATA%\SUTDio` (`~/Library/Application Support/SUTDio` on macOS,
`~/.local/share/sutdio` on Linux): `uv/`, `python/`, `venv/`, `ComfyUI/`, `cache/` and
`comfyui.log`. When setup is complete the shell starts the server with `venv`'s Python and
`--comfy-dir` pointing at that folder; `server.py`'s Start ComfyUI recognizes the
`venv/` + `ComfyUI/main.py` layout. Under Advanced, an existing ComfyUI (the old `~/comfyui`
layout or the Windows portable build) can be used as it is: setup checks its Python imports
aiohttp and then skips every install step. Only the shell's `file://` pages can call the wizard
or change models over IPC. The served UI can only ask for the model manager's window to open, and
is told when the models changed so it can read ComfyUI's lists again. The delete question is a
native dialog built in the main process.

## File layout

| Path | Contents |
|---|---|
| `server.py` | aiohttp app: static serving, ComfyUI proxy, start/stop ComfyUI, run logging |
| `run.sh` · `run.bat` | exec ComfyUI's venv Python with `server.py` (POSIX / Windows) |
| `static/index.html` | the single page: toolbar (pane toggles, search, connection popover), sidebar (modes, library), stage (results grid, floating composer), inspector (settings), prompt-builder sheet, modal, toasts |
| `static/app.js` | all client logic: state, graph builders, prompt builder, video/guides, results, persistence |
| `static/style.css` | the two-palette (light / system-dark / dark) design |
| `static/fonts/` | Instrument Serif (OFL 1.1, licence in `OFL.txt`), subset to Latin-1, for headings only |
| `desktop/` | Electron shell: `main.js` (spawn, wait/error/setup/models pages, tray), `wizard/` (setup wizard and model manager), `scripts/make-icon.mjs`, generated icons |
| `docs/` | this file, `usage.md`, `runs-log.md`, `wizard-spec.md`, `hardware-qa.md`, our FLUX.2 and MOSS-Image prompt notes, the README screenshots, and the vendored official prompt guides (`prompt-guide-t2i.md`, `prompt-guide-edit.md`; MIT © MiniMax) |
| `site/` | the public website: plain HTML, CSS and one script, deployed by GitHub Pages |
| `tests/` · `desktop/test/` | pytest for `server.py`, Node tests for the app code, shell and wizard |
| `runs.jsonl` | the append-only AI-use record (git-ignored) |

## Notes & limits

- `runs.jsonl` is written server-side; the UI call is fire-and-forget (a failed log POST is swallowed). The log is the durable record. Runs started from the desktop shell log to `%APPDATA%\SUTDio\runs.jsonl` instead, since the install folder is not writable.
- The desktop shell keeps its own browser profile, so `localStorage` state (persisted gallery, settings) is separate from a plain browser's at the same address.
- The persisted gallery keeps the last 200 runs, with graphs stripped; the full graph lives only in the logged record.
- Video has had much less testing than the image modes.
- Licence: Apache-2.0 (`LICENSE`), except the vendored guides, which are MIT © MiniMax.
