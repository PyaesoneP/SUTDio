# Setup wizard spec

How a student gets from a fresh machine to a first image with as few clicks as
possible. One primary button per screen. Advanced paths exist but stay folded
away. Windows is the primary target, macOS and Linux follow the same flow.

Status: implemented in `desktop/wizard/` (issues #18 to #22 and #55); see the
desktop section of `docs/architecture.md`. MiniMax H3 sets remain the primary
recommendations. FLUX.2 Klein 4B is offered next to them, and on its own where RAM rules
H3 out; the evidence is in `docs/hardware-qa.md`. Machines too small for
it still get an honest no-fit message. SDXL-Lightning
and SD 1.5 remain specification placeholders because the app has no graph paths for
those families yet.

## Design rules

- No admin rights. Everything installs under the user profile.
- Nothing touches PATH or a system Python.
- One primary button per screen. Secondary paths (point at an existing
  ComfyUI, skip the model, pick a weights folder) live under an advanced
  disclosure.
- Every step is retryable. Closing the window resumes where it left off.
- Errors are plain sentences with a Copy details button, never a stack trace.
- No telemetry. Detection results and progress stay on the machine. The run
  log remains the only record, as always local.
- Every download comes from the source allowlist below. Nothing else.

## Flow

### Phase 0. Preflight (instant, read only)

Detect and show: OS, GPU name, VRAM, system RAM, free disk on the target
drive. Methods:

| Value | Windows | macOS | Linux |
| --- | --- | --- | --- |
| GPU, VRAM | `nvidia-smi` query, then `Get-CimInstance Win32_VideoController` | `system_profiler` | `lspci` plus driver query |
| RAM | WMI `TotalPhysicalMemory` | `sysctl hw.memsize` | `/proc/meminfo` |
| Disk | `shutil.disk_usage` on `%LOCALAPPDATA%` | on `~/Applications` | on `~` |

Known pitfall: `AdapterRAM` in WMI caps at 4 GB on some drivers, so the
`nvidia-smi` path comes first. Detection can never block the wizard. A manual
dropdown (the seven hardware tiers below) is always available.

### Phase 1. Runtime install (one click)

Pinned versions, resumable, no prompts. The same sequence on every OS:

1. Fetch `uv` (single static binary from its GitHub releases).
2. `uv python install 3.12` gives a private, embedded CPython. No system
   Python required, nothing on PATH.
3. Create the venv under the app data folder.
4. Install PyTorch from the official index: CUDA wheels when an NVIDIA GPU is
   detected, CPU wheels otherwise.
5. Install ComfyUI requirements.
6. Clone ComfyUI at a pinned release tag into the private app folder
   (`%LOCALAPPDATA%\SUTDio\ComfyUI` on Windows). An existing ComfyUI is never
   modified. If one is found, the advanced path can adopt it instead.
7. Install the custom nodes the app needs, pinned to tested commits.
   ComfyUI-GGUF is required for the quantized models.
8. Launch ComfyUI headless and confirm readiness on `/system_stats`. This
   doubles as the authoritative GPU re-read (the handshake in issue #15).

State, logs and a retry point are written after every step (issue #22).

### Phase 2. Model recommendation, one-click download

Each set in `models.json` lists the VRAM and RAM it needs, and the wizard offers the
first three that fit, in manifest order. It shows the primary pick with honest numbers
(download size, rough minutes per 1024px image, trade-offs) plus at most two
alternatives, each with a download button. The result per machine:

| Hardware | Primary | Alternatives | Why |
| --- | --- | --- | --- |
| 24 GB VRAM, 32 GB+ RAM | MiniMax H3 (w4a8 transformer, nvfp4 encoder) | H3 int8 with the nvfp4 encoder, full H3 int8 | Full H3 Studio experience |
| 24 GB VRAM, under 32 GB RAM | MiniMax H3 (w4a8) | H3 int8 with the nvfp4 encoder, FLUX.2 Klein 4B | The full int8 encoder is larger than the card, so it needs the RAM |
| 8 to 16 GB VRAM, 32 GB+ RAM | MiniMax H3 (w4a8, offloading on smaller cards) | H3 int8 with the nvfp4 encoder, FLUX.2 Klein 4B | H3 remains the default; FLUX.2 is smaller and faster |
| 8 to 16 GB VRAM, 16 GB RAM | FLUX.2 Klein 4B | None | Passed with 5.5 GB of free VRAM and ComfyUI held to 12 GB of RAM |
| 6 GB VRAM, 16 GB+ RAM | FLUX.2 Klein 4B, "may be slow" | None | Passed in simulation; needs a run on a real card |
| 6 GB+ VRAM, 8 GB RAM | FLUX.2 Klein 4B, "experimental" | None | Passed in simulation; needs an SSD, since the model is read again for each new prompt |
| 4 GB VRAM, 16 GB+ RAM | FLUX.2 Klein 4B, "experimental" | None | Same |
| 4 GB VRAM, 8 GB RAM | None yet | None yet | Passed in simulation, but Windows may not leave enough RAM; needs a real machine |
| Under 4 GB VRAM or no GPU | None yet | CPU ComfyUI with SD 1.5 after validation | No current recommendation |

RAM is stated next to the recommendation, not hidden. The 8 GB H3 path needs
32 GB of system RAM, and the wizard says so before starting a 27 GB download,
not after.

Download manager behavior:

- Every file pinned by URL and SHA256 in a manifest shipped with the app
  (`models.json`, versioned in the repo). Checksums are verified before a file
  is moved into place.
- Resume via HTTP Range. A partial file survives a cancel or a crash.
- Per-file progress, overall progress, cancel at any time.
- Files land in the private ComfyUI folder's `models/` tree, with the
  subfolder (`diffusion_models`, `text_encoders`, `vae`, `checkpoints`) named
  in the manifest.
- "I already have weights" points the wizard at an existing folder; it hashes
  and recognizes known files instead of re-downloading.

### Phase 3. Smoke test and launch (issue #21)

One tiny generation on the chosen model through the real graph path. Pass
means the window opens into the app. Fail shows the actual error in one
sentence, the copy-details button, a retry, and a skip with a warning. Never
block the app on a skipped smoke test.

## Source allowlist

Runtime (code):

- GitHub releases of `astral-sh/uv` for the Python manager.
- PyPI for Python packages.
- The official PyTorch wheel index.
- `github.com/comfyanonymous/ComfyUI` at a pinned tag.
- Custom node repos, each pinned to a tested commit.

Weights: official owner repositories only, per the AGENTS.md rule. The default
lineup draws from Comfy-Org (MiniMax H3 repackages), MiniMax, Black Forest
Labs (FLUX.2 klein), ByteDance (SDXL-Lightning), and the maintained
stable-diffusion-v1-5 mirror of SD 1.5. Community quant repos are not in the
default lineup. If the 8 GB H3 path needs a community GGUF, that is a policy
change to discuss before the manifest ships.

Nothing else may be downloaded at any point in the wizard, and this is
enforceable: the downloader refuses any host outside the allowlist and any weight
repository outside the approved owner list.

## Model lineup and licenses

| Model | License | Commercial | Gated (HF login)? | Download size |
| --- | --- | --- | --- | --- |
| MiniMax H3 (official Comfy-Org files) | See MiniMax terms on each file | Check per file | No | 29 to 49 GB by set |
| FLUX.2 Klein 4B (FP8 distilled) | Apache 2.0 | Yes | No | ~12.45 GB with BF16 encoder and VAE |
| SDXL-Lightning | OpenRAIL++ (light use restrictions) | Mostly | No | ~7 GB |
| SD 1.5 fine-tune | CreativeML OpenRAIL-M | Mostly | No | 2 to 4 GB |

The FLUX.2 entry is `validated` and listed as a 16 GB alternative. Recommendation logic
filters any set whose manifest status is `candidate`, so a new family stays hidden until
a hardware run is recorded in `docs/hardware-qa.md`. This integration supports
text to image and image editing, not video. In the app, a renamed checkpoint needs an explicit model profile.

The lineup is deliberately gated-free: no model in the default set requires a
Hugging Face login or a click-through agreement, because a login wall breaks
the one-click promise. SD 3.5 and FLUX.1 dev stay out for that reason (and
FLUX.1 dev is non-commercial besides).

## State and resume (issue #22)

One JSON file in the app data folder: step list with per-step status, pinned
versions chosen on first run, model manifest entries completed, partial
download sizes, chosen model, last error. Atomic writes. Re-opening the wizard
resumes; cancel and retry are always available; reset means deleting one file.

## Acceptance criteria

- A clean Windows 11 machine with no Python goes from wizard launch to a
  generated smoke-test image with exactly three clicks (start, pick model,
  done) plus any network time.
- Killing the app at any point resumes without a redo of completed steps.
- No step requests admin rights.
- The downloader refuses any URL outside the allowlist, with a test proving it.
- Every recommended model's smoke test passes on its tier's reference hardware
  (the QA matrix in issue #26).
- The advanced path can adopt an existing ComfyUI and existing weights without
  downloading anything.

## Out of scope for v1

- Auto-update (issue #16 stays separate).
- H3 video weights, MOSS-Image and the Expand text model. The wizard recommends
  image models only; the app's Models window offers these after setup.
- Multi-GPU machines; the first detected GPU wins.
- Silent network installs on managed campus machines with proxy auth. Known
  corporate proxies may need the advanced folder picker; documented, not
  solved.
