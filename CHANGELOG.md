# Changelog

All notable changes to SUTDio are recorded here. This project is pre-release: tags move fast and the UI is not yet stable.

## Unreleased

### Fixed

- A run no longer sticks on **waiting** while ComfyUI is already working on it. ComfyUI sometimes reports the start before SUTDio has added the run to its list, and that report was dropped.
- Generating the same picture again shows the result straight away. ComfyUI can finish a repeat before it answers SUTDio, and the card then stayed **Queued** for good.
- Reloading the page during a run no longer leaves its card on **Queued**. SUTDio finds the run again within a few seconds.
- If ComfyUI restarts and loses a run, the card says so instead of waiting forever.

## [v0.5.0-beta.1]: 2026-12-28

Video gets the Prompt Builder, and References runs on the H3 model made for it. This release also closes ways for other web pages to reach SUTDio's local server.

### Added

- **Expand** runs in the AI-use record: each run of the text model goes in `runs.jsonl` with what it was given and what it wrote. If the text model works for 10 minutes without an answer, Expand stops it and says so, instead of showing "Expanding…" forever.
- **MiniMax H3 Video, References** in **Models**: the H3 model made for reference pictures, clips and sounds. It adds 16 GB if you already have MiniMax H3 Video.
- **Prompt Builder in Video**, for all four video types. You fill in shots with framing, camera moves and speech, then sounds and music, and it writes the labelled format MiniMax's guides ask for. In References, each picture, clip and sound gets a card saying what it is for, including editing or continuing a clip.

### Changed

- The app, the setup wizard and the website have a plainer look: small capital labels are now ordinary text at a readable size, and the drifting colour and grain behind the page are gone. On a phone-width window the results have wider margins.
- SUTDio starts even when its saved settings are damaged. A broken `config.json` or `window.json` in the desktop app, or broken saved page state in the browser, now falls back to defaults instead of stopping the app at a blank window or a page that never finishes loading. A saved window position that is no longer on any screen is dropped.
- Blue text, links and buttons are slightly darker in light mode (and links lighter in dark mode), so they are easier to read. They now meet the WCAG AA contrast level.
- The LoRA menu recognises more filenames. Names such as `minimax-h3-image-outpaint` and `pika_h3_flex` no longer show up for FLUX.2 or MOSS-Image, and files named after FLUX.2 or Klein 4B no longer show up for H3 or MOSS-Image. If a saved LoRA is named after another model, SUTDio removes it from the list, in Video too. A name that mentions no model is still offered for every model.
- Tab stays inside an open dialog, and closing it returns you to where you were. Screen readers announce errors as soon as they appear.
- **Stop ComfyUI** stops a program only after it has answered as ComfyUI. Before, it stopped whatever listened on ComfyUI's port. If ComfyUI is frozen and does not answer within 15 seconds, Stop now leaves it running and says how to close it by hand.
- Videos now load in Chromium, the engine behind Chrome, Edge and the desktop app. SUTDio's server left out a header it needs to play results and reference clips.
- Uploads larger than 1 GB are refused with a clear message. Uploads now pass through to ComfyUI as they arrive, so a large video no longer sits in memory first. A ComfyUI request that gets no answer for 5 minutes now fails instead of waiting forever.
- **References** in Video uses H3's reference model (`ref2va`) and no longer runs on the text and frames model (`fl2va`), which was not made for references. If you do not have it, SUTDio says where to get it. The model menu lists only the files that fit the video type. **↺ Settings** on an older References run switches to the new model and tells you so.
- Reference clips that are not 24 fps keep their speed. Before, a 30 fps phone clip reached H3 slowed down and out of step with its own sound. Reference videos now need ComfyUI 0.46 or newer.
- **Models** deletes a file only when it is safe. If SUTDio cannot tell whether ComfyUI is busy, if the file is behind a link, or if two copies of ComfyUI could be in use, it deletes nothing and says why.
- Setup checks the checksum of model files that are already there, instead of trusting a matching size. The first setup run after this update takes longer, because each file is read once.
- The run log (`runs.jsonl`) takes only run records: anything else sent to it is refused and not written. On Linux and macOS the log is now readable by its owner only, including a log made by an earlier version.

### Security

- SUTDio's local server refuses requests from other web pages. Before, a site open in the same browser could start or stop ComfyUI, queue work, or add false records to the run log.
- Text from saved runs or from ComfyUI can no longer run as script inside the app.
- The desktop window opens only SUTDio's own pages, and each page can use only the desktop features it needs.

## [v0.4.0-beta.2]: 2026-12-21

The first published 0.4.0 build. It has everything listed under v0.4.0-beta.1, and one change from trying that build on Windows. The full setup wizard worked in that trial, on one computer.

### Changed

- **Models** opens inside the SUTDio window instead of a separate one. It follows the app's light or dark theme, and the sidebar shows a running download's progress.

## v0.4.0-beta.1: 2026-12-21

Tagged for testing, not published.

SUTDio now sets itself up, and offers three image models instead of one.

### Added

- **Prompt builder, Something new**: a new edit step for an object that is in none of the pictures. Each card asks where it goes and what it touches, its size compared with something already in the picture, and how it takes the scene's light, with chips for contact shadows and matching grain. A cat-on-a-bench example shows it filled in.
- **Refine** on image result cards: makes the result Picture 1 in Image to Image and opens the builder on a follow-up draft for one change, so a nearly-right image gets fixed one thing per round instead of being regenerated.
- **Download and delete models in the desktop app**: **Models** in the sidebar lists the MiniMax H3 image and video sets, FLUX.2 Klein, MOSS-Image and the Expand text model. Downloads come from official sources, can be paused, and are checked. Deleting keeps files that another model needs and never touches your own copies.
- **MOSS-Image**: a third image model, strongest at words and layout, for Text to Image, Image to Image and Multi-image (up to four pictures). It adds a **Layout** editor for placing text and objects with boxes, **Expand** to turn a short idea into a detailed prompt, and **Follow a Picture** to keep a picture's depth or outline. Settings follow ComfyUI's official workflows, and the prompt builder writes in its style. See docs/usage.md for its files.
- **Expand for MiniMax H3**: the Expand button now also writes detailed prompts for H3 in Text to Image, and clear edit instructions in Image to Image and Multi-image after looking at your pictures. It needs the Qwen3.5 9B text model (see docs/usage.md).
- **Expand model menu** under Models & LoRAs: choose which Qwen3.5 9B file writes the prompts. Automatic now prefers the official file over others with a similar name, and so does MOSS-Image's text encoder.
- **Draft and Final sizes for H3 Image**: the sampling presets now offer 4 MP and 16 MP, and the Canvas section says that 16 MP gives the finest detail. The default stays at 3 MP. Size presets also leave custom pixels, which used to ignore them.
- **Setup wizard** in the desktop shell (#18 to #22, #55): on a machine with no usable Python, SUTDio opens a setup page instead of an error. It detects the GPU, VRAM, RAM and free disk, installs uv, a private Python 3.12, PyTorch (CUDA 13.0 with NVIDIA driver 580 or newer, CPU otherwise) and ComfyUI v0.49.0 with ComfyUI-GGUF into `%LOCALAPPDATA%\SUTDio`, recommends an official MiniMax H3 weight set for the hardware, downloads it with resume and checksum checks, and makes one test image. No admin rights, nothing on PATH, and downloads only from an allowlist of official sources. Progress survives a closed window or a crash.
- **FLUX.2 Klein 4B**: pinned FP8 distilled files and a text-to-image graph, offered by the setup wizard. H3 stays the default where it fits.
- **Model profile selector**: choose MiniMax H3 or FLUX.2 Klein 4B distilled/base explicitly, instead of relying on checkpoint filenames. A renamed adopted checkpoint now works, and entering FLUX.2 starts at its recommended 1024x1024. The prompt and pictures carry over when the model or profile changes.
- **FLUX.2 image editing**: Image to Image and Multi-image now work with FLUX.2 Klein 4B, using ComfyUI's official edit graph. Multi-image takes up to four pictures, labelled "image 1" to "image 4" as Black Forest Labs documents. Results keep the source picture's shape by default.
- **Prompt builder for FLUX.2**: the same steps and draft now write a prompt in the selected model's own style. FLUX.2 gets subject-first prose and direct edit instructions, its own examples, and writing notes based on Black Forest Labs' advice. Refine works with it too.
- **FLUX.2 hardware evidence**: the pinned distilled set was downloaded and SHA256-verified on the 12 GB reference machine, and passes on its GPU: 9 s for the first 512px image and 2.0 to 2.4 s per 1024px image once loaded. A simulated 8 GB card with 16 GB of RAM passes too; a real one is not tested. See `docs/hardware-qa.md`.
- **Start ComfyUI** also recognizes the wizard's layout (`venv/` next to `ComfyUI/main.py`).
- **Model minimums in the setup wizard**: each model set now states the VRAM and RAM it needs, instead of one list per hardware tier. FLUX.2 Klein 4B is offered on 8 and 12 GB cards, and is the pick on many machines that were offered nothing before: those with 16 GB of RAM, 6 GB cards (may be slow), and 4 GB cards or 8 GB of RAM (experimental, needs an SSD). The full H3 int8 set now needs 32 GB of RAM on 24 GB cards too.

### Fixed

- **Aspect ratio with MiniMax H3** is no longer empty when ComfyUI does not have the H3 Studio nodes, which the setup wizard does not install. Every picture came out square, and edits ignored the shape of the source picture.
- **Video** no longer picks an image-only checkpoint when both kinds of MiniMax H3 model are installed.
- **Pictures dragged from the results** into a picture slot are now measured, so `source image` follows their shape instead of falling back to a square.
- **Start ComfyUI** no longer opens a console window on Windows. Through a venv's `python.exe`, ComfyUI showed a terminal for as long as it ran.
- **Updates show up**: the page, `/static` and `/docs` are served with `Cache-Control: no-cache`. Without it the desktop window kept its stored copy of the old `app.js` and `style.css` after an update and showed the previous UI.
- **Switching back to MiniMax H3** always picks an H3 text encoder. It could pick another model's when one sorted first in the list.

### Changed

- **Model menu in the prompt box**: the image model is picked next to the prompt instead of inside the collapsed Models & LoRAs section. Picking a model now also loads its installed checkpoint, Auto shows which model it detected, and Generate refuses a checkpoint that does not match the chosen model.
- **Look and feel**: headings use a serif display face (Instrument Serif, OFL, about 20 KB per style), and the results heading shows a count. Results sit on a canvas a step darker than the side panes, as rounded images with the caption underneath instead of boxed cards, and fade out under a frosted composer. The selected sidebar item gets an accent bar, other sidebar icons stay grey, and the empty results page is an open page with a headline in place of a dashed box. Thumbnails that cannot load while ComfyUI is offline show a plain tile instead of a broken-image icon. Result cards now play their entrance animation; it referred to a keyframe that was never defined.
- **Header**: shows only the SUTDio logo. The "MiniMax H3 · ComfyUI" tagline is gone, since the app is not meant to stay tied to one model.
- **Prompt builder, What changes**: the chips name physical properties (light direction and colour, shadow direction, grain and sharpness) instead of "lighting and shadows match the original scene". The preview warns when a draft asks for the rest of the picture to stay unchanged alongside a change that touches all of it, such as rain, night or a painting style.

### Known limitations

- The setup wizard's parts are tested automatically, but the full run has not been tried on real student Windows computers.
- FLUX.2 Klein on 4, 6 and 8 GB cards was only simulated on a 12 GB card.
- Deleting a model while ComfyUI has it open has not been tried on Windows. If it fails, stop ComfyUI and try again.
- Video has had much less testing than the image modes.
- The installer is still unsigned, so SmartScreen warns on first run.

## [v0.3.0-beta.1]: 2026-12-16

SUTDio as a Windows desktop app: a native window, the tray, and an installer.

### Added

- **Electron shell** (`desktop/`): launches `server.py` with the same interpreter discovery as `run.sh` and `run.bat` (nothing bundled) and shows the served UI only once the server answers; the wait and failure states live in the window, with Retry, and a failed start quotes the server's own stderr ([#13](https://github.com/PyaesoneP/SUTDio/issues/13), [#15](https://github.com/PyaesoneP/SUTDio/issues/15)). Closing the window hides it to the tray so queued renders finish, and Quit stops the server it started. Honors `--port` and `%APPDATA%\SUTDio\config.json`, and attaches to a server already running on the port instead of spawning a second one.
- **NSIS installer** via electron-builder: `SUTDio-Setup-<version>.exe`, one-click and per-user (no admin on student machines), SUTDio icon, uninstaller, unsigned for the pilot ([#14](https://github.com/PyaesoneP/SUTDio/issues/14)). Desktop runs log to `%APPDATA%\SUTDio\runs.jsonl`, which survives uninstall.
- **Installer CI** (`.github/workflows/release-desktop.yml`): on a tag or manual run, builds on a Windows runner, writes a SHA-256, installs silently as a smoke test, and uploads the artifact ([#17](https://github.com/PyaesoneP/SUTDio/issues/17)).
- **Optional update check**: off by default. With `"updateCheck": true` the shell asks the GitHub Releases list for the newest published release, prereleases included, once per launch after the window is up, and offers a newer one as a notification ([#16](https://github.com/PyaesoneP/SUTDio/issues/16)). It is the app's only outbound call beyond ComfyUI, and failures are silent.

### Known limitations

- The installer is unsigned, so SmartScreen warns on first run; `desktop/README.md` states the expectation.
- The shell keeps its own browser profile, so the persisted gallery and settings are separate from a plain browser's at the same address.
- The installer CI now installs silently, checks the packaged files inside the asar and launches the app against a real Python on a Windows runner. Tray behavior, notifications and the first-run SmartScreen prompt still need a once-over on pilot hardware (milestone 5).

## [v0.2.0-beta.2]: 2026-12-13

Status: **draft pre-release**. Published once #47 and #48 are merged; the tag is created from `main` at that point.

A new window layout and an easier prompt builder.

### Changed

- **SUTDio name and logo**: a new mark, wordmark and palette ([#31](https://github.com/PyaesoneP/SUTDio/pull/31), [#32](https://github.com/PyaesoneP/SUTDio/pull/32)).
- **Three-pane window.** Modes and library filters sit in a sidebar, results fill the middle with the prompt in a floating composer, and settings move to an inspector on the right. Either side pane can be hidden; on narrow windows they slide in over the results.
- **ComfyUI controls** (Start, Stop, Interrupt, Clear queue, Free VRAM) moved into a popover on the connection pill. The composer offers Start ComfyUI when ComfyUI is down.
- **Prompt builder** opens as a sheet. Steps use plain words, phrase chips add common wording in one click, and Use Prompt / Add to Prompt sit in the header. Examples are listed when the draft is empty.
- **Look and feel.** Cards lead with the prompt, the live preview shows inside the running card, progress shows in a slim strip above the composer, and confirmations are small alerts. Modes are named Text to Image, Image to Image, Multi-image and References.

### Fixed

- Toolbar controls could sit off-screen below 680px ([#46](https://github.com/PyaesoneP/SUTDio/issues/46)).
- Ticking No text in the image ticked the wrong builder step.

### Known limitations

- On phones the prompt builder's preview sits below its steps.
- Still checked by scripted browser runs against a mocked ComfyUI only; there is no test suite in the repo yet.

## [v0.2.0-beta.1]: 2026-11-25

Status: **pre-release**.

### Added

- **Prompt builder** (Text → Image and the edit tabs): numbered steps following the official MiniMax H3-Image writing guides: Text → Image: image type (sets the opening line) → subject → layout → quoted lettering with placement (+ no-text toggle) → light/material/colour → optional exclusions and canvas ratio (with canvas-sync). Editing: one card per Picture (thumbnail + `⟨Picture N⟩ → ⟨Subject N⟩` relationship (fully/partially preserved, exact property transfer, weak reference) with detail and identity-lock quick chips) → target overview → changed details → optional text. Live assembled preview with a token-budget bar, per-step checklist, reference-tag chip row, official-style examples (Load example…), Guide viewer, and Replace/Add-to/Copy/Clear actions. Builder runs log `prompt_source: "builder"`.
- **Keyframe guides** for video: image or audio anchors at a frame index (negative = from the end), wired into the conditioning chain via `MiniMaxH3AddGuide`, with an outside-clip warning.
- **Stop ComfyUI** button (confirm dialog → SIGTERM the process on the configured ComfyUI port; never the server itself).
- **Start ComfyUI fallback**: launches `repo/venv/bin/python main.py --disable-pinned-memory --fp16-intermediates --fast-disk --port <port>` when no `launch.sh` exists.
- **Documentation**: `docs/usage.md` (walkthrough), `docs/architecture.md` (how it works), `docs/runs-log.md` (AI-use record schema); README restructured around the modes, features and pointers to docs.

### Changed

- **Apache License 2.0** for the repository (the vendored guides remain MIT © MiniMax).
- README rewritten: adds a system-requirements section (POSIX + lsof, ComfyUI + MiniMax H3 nodes or the official checkpoint path, Python 3.12+ with `aiohttp`, a modern browser) and points at `docs/`.
- `server.py`: `/docs` static serving (the vendored guides shown by the builder's Guide button), `/api/stop-comfy`, a `--log` default, and a connection-robustness fix in the proxy (499 on client abort).
- `run.sh`: default ComfyUI venv path (`repo/venv/bin/python`).
- `.gitignore`: ignores `*.log`.
- UI polish: theme toggle (system/light/dark), persisted bands/filters/gallery selection, collapsible sampling/models/output bands with live summaries.

### Known limitations

- The video path has no logged runs yet: gallery/graphs exercised by the image tabs only.
- `runs.jsonl` may contain smoke-probe records with no schema fields; skip them when aggregating.
- Vendored guides remain MIT © MiniMax (the rest of the repo is Apache-2.0).
- Persisted gallery keeps the last 200 runs with graphs stripped; the full API graph lives only in the `runs.jsonl` record.

[v0.2.0-beta.1]: https://github.com/PyaesoneP/SUTDio/releases/tag/v0.2.0-beta.1
[v0.2.0-beta.2]: https://github.com/PyaesoneP/SUTDio/releases/tag/v0.2.0-beta.2
[v0.3.0-beta.1]: https://github.com/PyaesoneP/SUTDio/releases/tag/v0.3.0-beta.1
[v0.4.0-beta.2]: https://github.com/PyaesoneP/SUTDio/releases/tag/v0.4.0-beta.2
[v0.5.0-beta.1]: https://github.com/PyaesoneP/SUTDio/releases/tag/v0.5.0-beta.1
