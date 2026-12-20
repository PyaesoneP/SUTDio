# Hardware QA evidence

Measured runs only. Download size is never peak memory: record both, separately.
A model stays `candidate` in `desktop/wizard/models.json` until a clean run on its
target tier passes. Contaminated or offload-only runs are recorded as such and do
not flip a status.

## Reference machine (2026-12-20)

- OS: Ubuntu, kernel 7.0.0-48-generic, x86_64
- GPU: NVIDIA GeForce RTX 5070 Ti Laptop GPU, 12,227 MiB, driver 595.112.07
- RAM: 30.30 GiB total
- ComfyUI: 0.46.0, commit `f99de883d5e65317c7f4a4b617b5aa7936622029`, at
  `~/comfyui/repo`, PyTorch 2.15.0+cu132
- Tier by `desktop/wizard/detect.js`: `vram8-ram32` (12 GiB VRAM, 32 GB RAM class),
  not `vram16`. A clean pass here would therefore be evidence for the 8 to 15 GB
  class as well as for 16 GB, but no tier text is changed until such a run exists.
- GPU occupancy during the session: the agent server (`basalt`, PID 440054) held
  9,888 MiB of the card, leaving about 2,055 MiB free. It was not stopped.

## FLUX.2 Klein 4B FP8 distilled (candidate)

Downloaded first, through the wizard's pinned `downloadSet`, into
`~/comfyui/repo/models/`. All three SHA256 values match `desktop/wizard/models.json`.
Total download: 12,451,817,860 bytes. No weights are committed to this repo.

| File | Subfolder | SHA256 (first 12) |
| --- | --- | --- |
| `flux-2-klein-4b-fp8.safetensors` | `diffusion_models` | `97ed34fe0567` |
| `qwen_3_4b.safetensors` | `text_encoders` | `6c671498573a` |
| `flux2-vae.safetensors` | `vae` | `868fe7b343cc` |

### GPU attempt: inconclusive, out of memory under `--lowvram`

Wizard smoke test (512px, 4 steps, CFG 1) with ComfyUI `--lowvram` failed in 3 s
at the text encoder: `torch.OutOfMemoryError`, 21.56 MiB free according to CUDA,
device limit 11.50 GiB. The GPU was mostly occupied by the resident agent server,
so this run says nothing about whether the set fits a free 12 GB or 16 GB card.
Status stays `candidate`. The required offload setting for a retry is a free GPU,
not a ComfyUI flag.

### CPU fallback: graph and files verified, not a VRAM result

ComfyUI `--cpu` (no GPU evidence):

| Run | Size | Result | Time | Host RAM |
| --- | --- | --- | --- | --- |
| Wizard smoke test | 512x512, 4 steps | Pass, `sutdio-setup-check_00001_.png` | 75 s | `MemAvailable` fell to 5,464,408 kB (baseline about 12.15 GB available) |
| App graph (`buildFlux2KleinImage` contract) | 1024x1024, 4 steps | Pass, `sutdio-app-flux2-1024_00001_.png` | 165 s | `MemAvailable` fell to 4,987,888 kB |

Recommended FLUX.2 resolution is 1024x1024 (1 MP, 1:1). Entering the FLUX.2
profile from H3 sets `mp` to 1. Distilled only: the base variant was not run.

### Other checks in this session

- Free VRAM: `POST /free` with `unload_models` and `free_memory` returned HTTP 200.
- Stop ComfyUI: the CPU server was stopped and port 8188 confirmed down.
- H3 regression: unit tests only (desktop suite and `tests/` suite, see below).
  No H3 generation was run: the H3 diffusion model and text encoder are symlinks
  to a Windows mount that is not present on this machine, the GPU was occupied,
  and the H3 set does not fit the host RAM on CPU.

## Next clean run (required before `validated`)

1. Free the GPU (stop the agent server, or run in a separate session), ComfyUI
   without `--lowvram`, same pinned files.
2. Wizard smoke test, then the app graph at 1024x1024. Sample peak VRAM and host
   RAM at 1 s intervals.
3. H3 regression generation, plus no-fit message checks on `vram8`, `vram6` and
   `low` via the manual tier override.
4. Only then flip `flux2-klein-4b-fp8.status` to `validated`, update the hardware
   table in `docs/wizard-spec.md` and `CHANGELOG.md` with the measured numbers,
   and open a focused PR. If peak VRAM stays under 12 GiB, also consider the
   `vram8-ram32` alternative in a separate decision.
