# SUTDio: usage

SUTDio is a local frontend for MiniMax H3, FLUX.2 Klein and MOSS-Image running in ComfyUI. One aiohttp server serves the UI and proxies ComfyUI, so everything happens on `127.0.0.1` and no data leaves your machine.

## Quick start

```sh
./run.sh          # Linux / macOS
run.bat           # Windows
# then the browser opens on http://127.0.0.1:8190
```

`run.sh` and `run.bat` exec ComfyUI's venv Python (`~/comfyui/repo/venv/bin/python`, or `%USERPROFILE%\comfyui\repo\venv\Scripts\python.exe` on Windows, unless `COMFY_PY` is set), which is already assumed to have `aiohttp`. Nothing else needs installing. The Windows desktop app starts the server for you, and its setup wizard can install ComfyUI and a model. The browser opens on start; pass `--no-browser` to suppress that, and launching again while the server runs just re-opens the tab instead of failing.

## The window

The window has three panes under a toolbar, laid out like a macOS app:

- **Sidebar** (left): **Create** lists the four modes; **Library** filters the results (All Results / Images / Videos / Failed, with counts). In the desktop app, **Manage** has **Models**, for [downloading and deleting them](#downloading-and-deleting-models).
- **Stage** (centre): the results grid, with the **composer** floating at the bottom. The composer holds the mode's inputs (source pictures, frames or references), the prompt, the **model** menu (image modes), **Prompt Builder**, **Expand** where the model supports it, and the round **Generate** button. While a run is active, a slim strip above it shows progress and a **Stop** button.
- **Inspector** (right): every setting that shapes the run, in collapsible groups (Canvas, Sampling, Models & LoRAs, Output; MOSS-Image adds Layout and Follow a Picture; video adds Canvas & Duration, References and Keyframe Guides). **Show API JSON** sits at the bottom.

The toolbar buttons at either end show or hide the sidebar and inspector (remembered). On narrow windows both slide in over the results instead.

The toolbar also has the search field, the theme switch (system → light → dark, persisted) and the connection pill. Clicking the pill opens the ComfyUI popover:

- **Start ComfyUI**: only shown when ComfyUI is unreachable (the composer also shows it, with a "ComfyUI isn't running" note). Runs `~/comfyui/launch.sh` (or, if that file does not exist, `repo/venv/bin/python main.py --disable-pinned-memory --fp16-intermediates --fast-disk --port <port>`) with output appended to `<comfy-dir>/comfyui.log`. On Windows the same button tries `launch.bat` first, then the ComfyUI portable layout (`python_embeded\python.exe` with `ComfyUI\main.py`), then `repo\venv\Scripts\python.exe`.
- **Interrupt current run** and **Clear queue**.
- **Free VRAM**: unloads models (`/free`).
- **Stop ComfyUI**: confirms first; then stops every process listening on the ComfyUI port (SIGTERM on POSIX, a hard tree kill via `taskkill` on Windows; never SUTDio itself).

## Modes

| Mode | Use for |
|---|---|
| Text to Image | New images from a prompt. |
| Image to Image | One-source editing: upload exactly one Picture 1. With MiniMax H3, `<Picture 1>` is auto-prepended to the prompt. |
| Multi-image | Up to 9 Pictures with MiniMax H3, up to 4 with FLUX.2 Klein or MOSS-Image (Picture 1 is the source). H3 refers to extra pictures as `<Picture 2>`…; the other two call them `image 2`…. The builder supports one card per Picture. |
| Video | Text → video, first/first+last frame, or reference-guided video (see below). |

Each mode has separate persisted form state (`localStorage`, prefix `h3studio.`), including its model, so Text to Image can stay on one model while Image to Image uses another.

### Editing with FLUX.2 Klein

Write the change as an instruction: what changes, and what it becomes. The pictures already carry the visual detail, so there is no need to describe them again.

- One picture: "Change the mug's colour from red to deep cobalt blue."
- Several pictures: give each one a role and say where things go. "Place the lamp from image 2 on the right side of the table in image 1, next to the books."

Be exact about position. In testing, "on the table" alone put a lamp inside a mug. The result follows the shape of image 1 unless you pick another aspect ratio.

Black Forest Labs' own advice is in its [prompt reference](https://docs.bfl.ai/guides/prompting_unified_reference) (see FLUX.2 [klein]) and [FLUX.2 image editing](https://docs.bfl.ai/flux_2/flux2_image_editing) pages.

## Expand

**Expand**, next to Prompt Builder, turns a short idea into a detailed prompt with a language model on your own computer. It works in Text to Image with MiniMax H3 and MOSS-Image, and in Image to Image and Multi-image with MiniMax H3. Both were trained on long descriptions, so it helps most with one-line prompts: in our tests a one-line chart prompt gave a table of gibberish with H3, and the expanded one a correct bar chart.

The result replaces the prompt box so you can read and change it first; **Undo** brings the short one back. It fills in details you did not give, so check that you agree with them. Put words that should appear in the picture in double quotes; SUTDio warns you if any went missing.

**For edits**, add your pictures first: the language model looks at them, then writes what changes and what stays. Say which picture you mean when there are several ("put the cat from the second picture next to the mug"). In our blind test of eight roughly typed edits, the expanded instructions did what was asked far more often than the short ones, which left a kite in place and forgot a bar in a chart. Read the result before you generate, because it can still miss, or change something you did not mention: in one test it also cleared away two books.

Expand needs `qwen3.5_9b_w4a8_gptq.safetensors` (7.3 GB) from [Comfy-Org/Qwen3.5](https://huggingface.co/Comfy-Org/Qwen3.5) in ComfyUI's `models/text_encoders` folder. The desktop app can [download it for you](#downloading-and-deleting-models) as **Expand text model**. It runs before the image model and does not need more VRAM than H3 does: on a 12 GB card it took 2 to 11 seconds, slowest when the text model was not loaded yet, and peaked at about 9 GB.

To use another Qwen3.5 9B file, pick it under **Models & LoRAs ▸ Expand model**. The choice applies to every mode. **Automatic** uses the official file above when it is there, and the selected text encoder with MOSS-Image. The menu lists `.safetensors` files whose names start with `qwen3.5_9b`; GGUF files do not work.

## Downloading and deleting models

In the desktop app, open **Models** in the sidebar. It is also under **Models & LoRAs** in the inspector and in the tray menu, and the start screen offers **Download a model** when you have none. The page opens in the same window and lists the models SUTDio knows, with their size and what is already on this computer. Pick a mode or a library filter to go back. A download keeps running, with its progress next to **Models** in the sidebar.

- **Download** fetches only the files you are missing, from the official sources, and checks each one. You can pause, close the window or quit; the next download carries on where it stopped. New models appear in the app's menus without a restart.
- **Delete** shows which files go and how much space that frees, then asks. Files that another installed model uses are kept. It waits for the queue to be empty. If a file is in use, stop ComfyUI from the connection menu and try again.

SUTDio only deletes files it can download again. Your own copies, links to other folders, and different files with the same name are left alone, and other model files in the folder are not listed. Use **Open folder** for those. In a plain browser **Models** is not there, because only the desktop app can change files on your computer.

## MOSS-Image

MOSS-Image is the strongest of the three at words and layout: posters, notices and infographics. Pick it in the model menu in the prompt box. Still proofread the result, because it does make spelling mistakes.

The desktop app can [download it for you](#downloading-and-deleting-models). To do it by hand, put these files from [Comfy-Org/MOSS-Image](https://huggingface.co/Comfy-Org/MOSS-Image) in ComfyUI's `models` folder:

| File | Folder | For |
|---|---|---|
| `moss_image_sft_int8_convrot.safetensors` | `diffusion_models` | everything |
| `qwen3.5_9b_w4a8_gptq.safetensors` | `text_encoders` | everything |
| `flux2-vae.safetensors` (the same file FLUX.2 uses) | `vae` | everything |
| `moss_image_edit_lora_rank_64_bf16.safetensors` | `loras` | editing pictures |
| `moss_image_color_depth_control.safetensors` | `loras` | following a picture |
| `moge_3_vitl_fp16.safetensors`, from [Comfy-Org/MoGe](https://huggingface.co/Comfy-Org/MoGe) | `geometry_estimation` | reading a picture's depth or outline |

Generate names the missing file if a feature needs one you do not have. SUTDio loads the two LoRAs by itself; do not add them to the LoRA stack.

**Expand** works here too, with the text encoder MOSS-Image already uses. See [Expand](#expand).

**Layout** (inspector, Text to Image) says where things go. Drag on the preview to draw a box, drag a box to move it, drag its corner to resize it, or type the position. Give a text box its exact words and how they look; describe what goes in an object or person box. The prompt box still describes the whole picture. Without boxes the prompt is used as written.

**Follow a Picture** (inspector, Text to Image) keeps the depth and pose of a picture while the prompt decides everything else. It can also take only the outline (which only works when open sky is behind the subject), use a depth map you already have, or follow a map of flat colour regions. Lower **Follow until** to let the last steps draw more freely. **A description, for Expand only** shows the picture to Expand and not to the image model.

**Editing** works like FLUX.2: say what changes, then what stays. Changing a colour or material works best. In our tests, replacing an object with a very different one left parts of the old one behind, and with several pictures the placement was only roughly right.

Under Sampling, MOSS-Image also has CFG, a negative prompt and skip-layer guidance. The defaults come from ComfyUI's official workflows and change with the task. Use **Small text · 2 MP** when the picture holds small print. See the [writing notes](prompt-notes-moss.md) for prompt advice.

## Prompt builder

Opens as a sheet from **Prompt Builder** in the composer, in every mode. You fill in short numbered steps and it writes a full prompt in the order the official guide asks for. The **Preview** column shows that prompt as you type.

Most text steps have phrase chips underneath (for example "a wide shot", "golden-hour sunlight", "watermarks"). Click one to add the phrase to the field; click it again to take it out. A chip is lit while its phrase is in the field, including when you typed it yourself. Each step's number turns into a tick once it is filled, and the sheet's title shows how many steps are done.

**Text to Image**

1. Kind of image (photo, cinematic, illustration, painting, poster, infographic, UI screen, product shot, logo, grid/storyboard, free text): sets how the prompt opens; the line below shows the opening.
2. Subject: who or what, doing what, and where, as one moment.
3. Framing and layout (optional): how close the camera is and where things sit.
4. Text in the image: every word that should appear, one entry per block of text, with where and how it is printed. Tick **No text in the image** to say so instead.
5. Light and look: light, colour and materials.
6. Leave out and shape (optional): things that must not appear, and a shape (aspect ratio). With **Also set the canvas to this shape** ticked, **Use Prompt** also sets Canvas ▸ Aspect ratio.

**Image to Image / Multi-image**

1. Your pictures: one card per picture in the composer. Say what it shows, then pick what happens to it: **Keep as is**, **Keep, but change** (say what stays and what changes; chips cover keeping a person's face while changing clothes, pose or expression), **Borrow a property** (one exact colour or material) or **Loose inspiration**. The prompt still uses the guide's wording (fully preserved, partially preserved, exact property transfer, weak reference). With no pictures yet, the card offers **Add Pictures…**.
2. Result: finish the sentence "The target image …".
3. Something new (optional): one card per thing that is in none of your pictures, such as a person or an animal added to a photo. Say what it is, where it goes and what it touches, its size compared with something already in the picture ("about as tall as the bench backrest"), and how it takes the scene's light. Chips under the light field add contact shadows, matching grain and similar wording. Size and light are what stop an added object looking pasted on.
4. What changes: the finished state, not instructions. The chips use physical wording (light direction and colour, which way new shadows fall, matching grain and sharpness) because a line like "lighting matches the scene" gives the model nothing to act on. If the draft asks for the rest of the picture to stay unchanged while also changing the whole picture (rain, night, a new season, a painting style), the Preview column warns that the model can't do both and suggests naming what stays instead.
5. Text in the image: optional.

**Video: Text to Video, First frame, First + last frame**

1. Style (optional): the kind of film, its light and its colours.
2. Shots: one card per shot. Say what happens, and pick the framing and how the camera moves, how far and how fast. **Add speech** asks who speaks, the exact words, the language and the tone. **Add shot** starts a new shot, with the second at which it begins.
3. Sounds: places, objects and movement, but not speech. Left empty, the prompt asks for natural sound.
4. Background music: instruments, speed and volume. Left empty, there is none.

These three types share one draft. For the frame types, the builder writes the opening line that tells H3 where your pictures fall, using the video's real length (5 s becomes 5.17 s). If you change the duration after **Use Prompt** in First + last frame, the hint under the prompt box says the line is out of date.

**Video: References**

References has its own draft, and two steps before the ones above:

1. Your references: one card per picture, clip and sound, asking what it is for.
   - A picture can be someone or something to show, another view of the same subject, a style, or the first or last frame.
   - A clip can be something to show, the clip to edit, the clip to continue, or a guide for camera moves and pacing.
   - A sound can be a voice, the background music, the whole soundtrack or a style of music. A clip's own sound gets a card too, unless **Use each reference video's soundtrack** is off.
2. The video in one sentence.

To edit a clip, set its card to **The clip to edit**, say what must stay the same, and describe the change in step 2 and in the shot. If the video's length or shape does not suit the clip, the card offers to set them. It picks the longest length H3 can fill from the clip, so a 7 s clip gives 6.58 s.

Everything you want to show gets a `<Subject N>` tag. Put it in each shot where it appears, using the chips in the Preview column. The numbers can change when you add, move or remove a reference, and the builder updates the tags in its steps to match. It does not touch a prompt you already placed in the prompt box, so press **Use Prompt** again. If you remove a reference, its tag reads `<Subject ?>` until you change it or take it out. Adding a new reference does not fill it in.

In Video the Preview column warns about shots that start too late or out of order, tags with no reference, and subjects that are in no shot. The format comes from MiniMax's guides: see the [writing notes](prompt-notes-video.md).

While you edit an image, the Preview column offers `<Picture N>` and `<Subject N>` chips (`image N` under FLUX.2) that insert the tag where you are typing.

**With FLUX.2 Klein**

The steps and your draft stay the same when you switch models, but the prompt is written differently:

- New images start with the subject and end with the style ("Style: naturalistic photograph."). FLUX.2 has no negative prompts, so "Must not appear" and "No text in the image" are hidden and left out of the prompt; your H3 entries are kept for when you switch back. Only shapes FLUX.2 offers are listed.
- Edits are instructions. Step 2 is **The edit** ("Place the lamp from image 2 on the table in image 1") and is stored separately from H3's **Result** sentence. A **Keep, but change** card becomes "Change the mug in image 1 from red to blue." Pictures are called `image 1`, and any H3 tags in the draft are converted.
- The preview warns when the prompt names a picture you have not added, such as `image 2` with one picture loaded.
- The preview counts words instead of tokens, and the guide button opens our [FLUX.2 writing notes](prompt-notes-flux2.md).

**With MOSS-Image**

New images are written as a description of the finished picture. "Must not appear" and "No text in the image" go into the negative prompt, which **Use Prompt** fills in as well. Edits are instructions, as with FLUX.2, in the wording its edit LoRA was trained on ("Change only the mug to blue. Keep everything else unchanged.").

Actions: **Use Prompt** replaces the prompt box (Ctrl/Cmd+Enter does the same while typing in the sheet), **Add to Prompt** adds after what is there, and both close the sheet. **Close** (or Escape) keeps your draft for next time. Under the preview: **Copy**, **Clear**, an **Examples…** menu (asks before replacing a draft), and **Official writing guide** (opens the vendored guide). With an empty draft, the examples are listed in the Preview column instead. Runs produced from the builder are logged with `prompt_source: "builder"`; typing raw into the prompt box logs `prompt_source: "raw"`.

Builder examples are official-style briefs (potter photograph, sales dashboard for Text to Image; blue-cup local colour edit, fashion-poster property transfer, cat added to a park bench, identity-locked café portrait for editing). Nothing in the app writes anything outside the brief.

## Canvas

Image modes: aspect ratio (or `source image`, which follows Picture 1's geometry) + megapixels → width/height computed as `sqrt(area·ratio)`, rounded to 32 px. The shapes on offer depend on the model. Custom width/height inputs are also available. With MiniMax H3 Image, the sampling presets include **Draft · 4 MP** and **Final · 16 MP**: small numerals and busy scenes came out cleaner at 16 MP, at two to five times the run time. Changing the size also changes the composition, even with the same seed.

Video modes: aspect (or `match first frame`, or `custom pixels`) with an area cap (768×1344) and a size preset (0.2 / 0.4 / 0.6 / 0.8 / native MP), then rounded to 32 px. Width/height inputs are also available.

## Video

Variables:

- **Video mode**: Text to Video / First frame / First + last frame / References.
- **Reference images**: up to 9, `<Picture N>`; draggable to reorder. **Reference videos**: up to 3, `<Video N>`, 2–15 s each. **Reference audio**: up to 3, `<Audio N>`. Toggle **Use each reference video's soundtrack** to also pass each video's audio as `<Audio N>` input.
- **Model for References**: H3 has a separate video model for references. Its files have `ref2va` in the name, and the other video types use `fl2va`. The model menu lists only the files that fit the video type, and switches to the same build of the other model when you have it. The desktop app downloads it as **MiniMax H3 Video, References**, which adds 16 GB if you already have MiniMax H3 Video. To do it by hand, put `minimax_h3_ref2va_pruned_w6a8.safetensors` from [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3) in ComfyUI's `models/diffusion_models` folder.
- **Reference clip speed**: H3 reads every clip as 24 fps, so SUTDio converts clips at other frame rates first and their speed stays right. Reference videos need ComfyUI 0.46 or newer. Only the first part of a clip is used, up to the duration you set. Converting holds several copies of the clip in RAM for a moment, so cut long 1080p clips down first if memory is short.
- **Reference image size**: `match` (generation area, faster) or `max` (2048 px, best identity, slower).
- **Duration**: 0.5–15 s slider; output frame count is `max(5, round(sec × 24))` advanced to `n % 17 === 5` (H3 samples on a 17k+5 frame grid; the trained range is ≈ 5–15 s / 124–362 frames).
- **Frame rate (output)**: default 24 fps. H3 always makes 24 frames a second, so another value only makes the saved file play faster or slower, and its sound no longer matches the picture. Times in the Prompt Builder follow H3's 24 fps.
- **Output**: container (auto/mp4/mkv/webm), codec (auto/h264/av1), optional H.264 CRF (blank = auto), bit depth (auto/8/10), colour space (sRGB/HDR/HDR PQ), and a **Include generated audio track** toggle.
- **Sigma shift**: optional override for video and audio (off by default; the node chain applies its own shift when unchecked).

Keyframe guides pin an image or audio anchor at a frame index (negative = count from the end). They are wired in as `MiniMaxH3AddGuide` nodes between the reference chain and the sampler. An outside-clip warning appears when a guide exceeds the frame count.

## Sampling & models

- **Steps / Sampler / Scheduler**: read live from ComfyUI `/object_info`. Sampling presets render per mode: Text to Image shows official-checkpoint (6 steps, CFG 1, auto-selected for `h3_image` checkpoints) / Quality / Turbo / Preview / Final; Video shows Template / Turbo LoRA / Draft / Final. LoRA strength 0 or None is skipped.
- **Seed**: number + dice randomizer; **After each run**: keep / increment / randomize (index 0 keeps the base seed); **Batch count**: 1–64 runs, with per-index seeds.
- **Models & LoRAs**: diffusion model, text encoder, (image) VAE or (video) video VAE + audio VAE, weight dtype (video), and a multi-row LoRA stack. The turbo LoRA is detected from its filename. The LoRA menu goes by filename: it leaves out files named after another model, and lists a name that mentions none (`lora.safetensors`) for all of them. If a LoRA is missing from the menu, rename the file so it names the right model. For images, the model menu in the composer picks the matching file here; after renaming a checkpoint, choose its model in the menu and then its file in this list.
- **Output**: filename prefix (with a video default `video/h3studio`) plus the video output options above.

## Results gallery

Every queued run appears immediately and updates live over the websocket (`executing` → per-node progress, `executed` → outputs, `execution_success` / `execution_error` → finished). SUTDio also asks ComfyUI about unfinished runs every 3 seconds, so a run carries on after you reload the page, without a percentage, and one that ComfyUI lost in a restart is marked as failed. Result cards lead with the prompt, then mode, seed, time and a one-line summary, plus any error; a running card shows ComfyUI's live preview inside it. The sidebar's Library list filters the grid, the toolbar search matches seed, prompt or run id, and selecting cards (round check on hover) opens bulk actions: download, send-to-Edit (single image → Image to Image; multi-image → Multi-image), remove, clear. Clicking a card opens a lightbox (arrows to navigate, Escape to close).

An image card's **Refine** action (the wand) is for fixing one thing in a result that is nearly right. It makes the image Picture 1 in Image to Image and opens the Prompt Builder on a follow-up draft: a card set to **Keep, but change**, a Result that starts "is the same image with one change:", and What changes set to keep everything outside the edited area and the framing. Name the part to fix, finish the sentence and generate. Then refine the new result for the next fix. One change per round works better than regenerating with a longer prompt. If you already have an Image to Image draft, it asks before replacing it.

Drag any result image into a drop zone, or paste with Ctrl+V, to use it as an input. On a card: **Send to Edit**, **↺ Settings** (restores mode + every form setting + lists + guides; a References run made before that mode had its own model gets the new model, and a notice names both), copy seed.

**Show API JSON** (bottom of the inspector) shows or downloads the exact graph for the current seed. Repeat a run from a script with it.

## Logging

Every finished or failed run is appended to the log with its prompt, inputs, outputs, settings and the full API graph (see `docs/runs-log.md`). The log is server-side JSONL and is **git-ignored**: it contains prompts and outputs, so do not commit it. `--log` points it at a project directory. Note the record is written even when the UI is closed or the tab crashes; the server adds the `logged` timestamp.

## Keyboard & shortcuts

- **Ctrl/Cmd+Enter**: generate (or, while typing in the prompt builder, apply the assembled draft).
- **Escape**: close the lightbox, dialog, ComfyUI popover, Prompt Builder sheet or an overlaid pane.
- Arrow keys: lightbox navigation.
- Up / Down (also Left / Right), Home / End: move between modes in the sidebar.

## Persistence

Form state, lists, guides, theme, collapsible bands and the last 200 runs are kept in `localStorage` (prefix `h3studio.`; quota-tolerant). Graphs are stripped from the persisted runs (they live in the log).
