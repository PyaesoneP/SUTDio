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
  class as well as for 16 GB.
- GPU occupancy during the first session: the agent server (`basalt`, PID 440054) held
  9,888 MiB of the card, leaving about 2,055 MiB free. It was not stopped.

## FLUX.2 Klein 4B FP8 distilled (validated)

Downloaded first, through the wizard's pinned `downloadSet`, into
`~/comfyui/repo/models/`. All three SHA256 values match `desktop/wizard/models.json`.
Total download: 12,451,817,860 bytes. No weights are committed to this repo.

| File | Subfolder | SHA256 (first 12) |
| --- | --- | --- |
| `flux-2-klein-4b-fp8.safetensors` | `diffusion_models` | `97ed34fe0567` |
| `qwen_3_4b.safetensors` | `text_encoders` | `6c671498573a` |
| `flux2-vae.safetensors` | `vae` | `868fe7b343cc` |

### GPU run: pass

Second session on 2026-12-20, with the card otherwise idle. ComfyUI 0.46.0 at its default
memory settings (no `--lowvram`). All three SHA256 values were checked again. VRAM was
sampled about every 200 ms and is the total for the card.

| Run | Wall time | Peak VRAM | Lowest `MemAvailable` |
| --- | --- | --- | --- |
| Wizard smoke test, 512x512, first load | 9.0 s | 11,520 MiB | 25,521 MiB |
| App graph, 1024x1024, after `POST /free` | 3.0 s | 11,712 MiB | 25,451 MiB |
| App graph, 1024x1024, loaded, new prompt (2 runs) | 2.4 s | 11,648 MiB | 25,423 MiB |
| App graph, 1024x1024, loaded, same prompt | 2.0 s | 11,392 MiB | 25,419 MiB |
| H3 regression: `h3-int8-nvfp4` smoke test, 512x512 | 26.5 s | 11,518 MiB | 8,854 MiB |
| FLUX.2 smoke test again, straight after H3 | 6.8 s | 11,452 MiB | 10,824 MiB |

- Output quality: the product and portrait images were clean, including hands. Text is less
  reliable: one of two posters doubled a letter and ran off the edge of the sheet.
- The app graph came from the real `buildFlux2KleinImage` in `static/app.js`, queued directly
  to ComfyUI. The browser UI was not clicked through.

### Editing, through the browser UI

Same machine and ComfyUI settings. Pictures were generated for the test. Times are the app's
own run times, which are taken after the model is loaded.

| Run | Output | Time |
| --- | --- | --- |
| Image to Image, recolour a mug | 1248x832 | 4.8 s |
| Multi-image, 2 pictures, place a lamp on a table | 1248x832 | 7.6 s |
| Multi-image, 4 pictures | 1248x832 | 15.6 s |

- Peak VRAM for the whole session was 11,746 MiB, sampled every 200 ms.
- The recolour left the rest of the picture in place: no pixel shift, and an average
  difference of 3.7 out of 255 across the right half.
- A 2527x2999 upload also worked and kept its shape (928x1120).
- The four-picture run followed the recolour but put the lamp inside the mug. Its prompt only
  said "on the table"; the two-picture prompt named a spot and was placed correctly.
- Not tested: the base variant, LoRAs with edits, and editing photos of people.

### Less memory, simulated

Same machine and ComfyUI, started with the flags the wizard and Start ComfyUI use
(`--disable-pinned-memory --fp16-intermediates --fast-disk`). A second process held VRAM so
that only 7,500 or 5,500 MiB was free. For the 16 GB RAM rows, a cgroup held ComfyUI to 12 GB
of RAM, file cache included, with no swap. Model files were dropped from the cache before each
column. Times are wall seconds, one run each.

| Run | 12 GB card | 7.5 GB free | 7.5 GB free, 12 GB RAM | 5.5 GB free, 12 GB RAM |
| --- | --- | --- | --- | --- |
| FLUX.2 smoke test, 512x512, first load | 9.8 | 10.1 | 9.8 | 10.3 |
| FLUX.2 1024x1024, new prompt (2 runs) | 2.7, 2.7 | 3.1, 3.0 | 4.2, 8.2 | 10.1, 9.5 |
| FLUX.2 edit, 1 picture | 5.1 | 5.5 | 11.5 | 12.5 |
| FLUX.2 edit, 4 pictures | 16.0 | 16.5 | 22.5 | 23.0 |
| H3 `h3-int8-nvfp4` smoke test, after FLUX.2 | 25.8 | 43.4 | 44.2 | not run |
| H3 `h3-int8-nvfp4` 1024x1024, 6 steps | 24.3 | 56.5 | 53.9 | not run |

- No run failed. Images made with a fixed seed looked the same in every column.
- H3 also passed on the full card with 12 GB of RAM (37.4 s smoke, 42.9 s at 1024x1024), and
  its smoke test passed with 5.5 GB free and normal RAM (25.2 s).

FLUX.2 again with less of both, same method:

| Run | 5.5 GB free, 5 GB RAM | 3.5 GB free, 12 GB RAM | 3.5 GB free, 5 GB RAM |
| --- | --- | --- | --- |
| Smoke test, 512x512, first load | 10.4 | 10.2 | 11.2 |
| 1024x1024, new prompt (2 runs) | 9.5, 9.7 | 10.3, 10.1 | 9.5, 9.5 |
| Edit, 1 picture | 12.9 | 12.4 | 13.0 |
| Edit, 4 pictures | 25.0 | 22.1 | 22.5 |

- These also passed, and the fixed-seed images were identical to the full card's.
- With little memory, most of the time is probably disk reads: the encoder and image model are
  about 11 GiB, and this SSD reads 1.7 GB/s. A SATA SSD or hard disk would be much slower.
- The wizard offers FLUX.2 without a caution from 8 GB of VRAM and 16 GB of RAM, where the 5.5 GB
  run leaves room for Windows and other programs. Below that it says "may be slow" (6 GB cards)
  or "experimental" (8 GB of RAM, or 4 GB cards). 4 GB of VRAM with 8 GB of RAM is not offered.
- H3's minimums are unchanged. These runs suggest 32 GB of RAM is stricter than it has to be,
  but they used `h3-int8-nvfp4`, not the recommended `h3-w4a8`, and no real 16 GB machine.

Limits of this evidence:

- ComfyUI loads weights dynamically and fills most of the card, so these peaks are not
  minimum requirements.
- The 8 GB and 16 GB RAM results are simulated. ComfyUI still saw a 12 GB card, and the GPU
  and SSD are faster than in many laptops with less memory. No real 4, 6, 8 or 16 GB card was tested.
- The wizard pins ComfyUI v0.49.0. This run used 0.46.0.
- The first load may have been helped by files already cached in RAM.

### First GPU attempt: inconclusive, out of memory under `--lowvram`

Wizard smoke test (512px, 4 steps, CFG 1) with ComfyUI `--lowvram` failed in 3 s
at the text encoder: `torch.OutOfMemoryError`, 21.56 MiB free according to CUDA,
device limit 11.50 GiB. The GPU was mostly occupied by the resident agent server,
so this run says nothing about whether the set fits a free 12 GB or 16 GB card.
What the passing run needed was a free GPU, not a ComfyUI flag.

### CPU fallback: graph and files verified, not a VRAM result

ComfyUI `--cpu` (no GPU evidence):

| Run | Size | Result | Time | Host RAM |
| --- | --- | --- | --- | --- |
| Wizard smoke test | 512x512, 4 steps | Pass, `sutdio-setup-check_00001_.png` | 75 s | `MemAvailable` fell to 5,464,408 kB (baseline about 12.15 GB available) |
| App graph (`buildFlux2KleinImage` contract) | 1024x1024, 4 steps | Pass, `sutdio-app-flux2-1024_00001_.png` | 165 s | `MemAvailable` fell to 4,987,888 kB |

Recommended FLUX.2 resolution is 1024x1024 (1 MP, 1:1). Entering the FLUX.2
profile from H3 sets `mp` to 1. Distilled only: the base variant was not run.

### Other checks in the first session

- Free VRAM: `POST /free` with `unload_models` and `free_memory` returned HTTP 200.
- Stop ComfyUI: the CPU server was stopped and port 8188 confirmed down.
- H3 regression: unit tests only (desktop suite and `tests/` suite, see below).
  No H3 generation was run: the H3 diffusion model and text encoder are symlinks
  to a Windows mount that is not present on this machine, the GPU was occupied,
  and the H3 set does not fit the host RAM on CPU.

## Still to run

1. The same set on a 16 GB card, with the ComfyUI version the wizard installs.
2. Real 4, 6 and 8 GB cards. The wizard already offers FLUX.2 there, based on the simulation above.
