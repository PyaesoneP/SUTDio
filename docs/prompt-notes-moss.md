# Writing prompts for MOSS-Image

Our own summary of the public advice from the MOSS-Image authors (OpenMOSS) and ComfyUI's official
workflows. The prompt builder follows these notes when MOSS-Image is selected.

## New images

- Describe the finished picture, in detail. The model was trained on long captions, so a few words
  leave it guessing. **Expand** writes the detail for you from a short idea.
- Open with the medium and the subject: "A studio photograph of ...", "A flat vector poster of ...".
- Then say what is where, how close the camera is, where the light comes from, and the colours and
  materials.
- Put every word that should appear in double quotes, exactly as it should read. Say where it goes,
  how large it is, and its typeface and colour. Start a new line where the text should break.
- English works best, since most of the training data is English. Chinese works too.
- Put what you do not want in the negative prompt, not in the prompt.
- 1 to 2 MP is the recommended size. Use 2 MP when the picture holds small text.

## Layout

- Use boxes when position matters: posters, notices, several panels, or text that must sit in one place.
- Keep the prompt box for the whole picture: medium, mood, background, palette. Describe each thing in
  its own box.
- A box says where something goes. It does not draw a border or a panel.
- Give text enough room. A paragraph needs a bigger box than a title.
- The authors call layout control experimental.

## Editing pictures

- Name the one thing that changes and what it becomes, then what stays: "Change only the blue jacket to
  a red raincoat. Keep the face, hair, pose, background and composition unchanged."
- With several pictures, say what each one is for. The adapter's author says this still needs evaluation,
  so expect mixed results.
- Keep CFG at 4. ComfyUI's notes say lower values can add things you did not ask for.

## Following a picture

- The picture gives the shape. Everything else (who, where, materials, light, style) comes from the prompt.
- **Depth** keeps the pose and arrangement. **Outline** keeps only the silhouette, and only works when
  open sky is behind the subject. Without sky it came out blank in our tests. Large lettering in the
  picture can show up in the result too, so pick a picture without any.
- "Follow until" at 0.6 fixes the arrangement and lets the last steps draw freely. Raise it when the
  shape drifts.

## Sources

- OpenMOSS user guide: https://github.com/OpenMOSS/MOSS-Image/blob/main/USERGUIDE.md
- OpenMOSS prompt enhancer: https://github.com/OpenMOSS/MOSS-Image/tree/main/skills/moss-image-prompt-enhancer
- ComfyUI's MOSS-Image workflows and files: https://huggingface.co/Comfy-Org/MOSS-Image
- The edit adapter: https://huggingface.co/chinoll/Moss-Image-Edit
