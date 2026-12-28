# Writing prompts for MiniMax H3 video

Our own summary of MiniMax's public prompt guides for H3 video, and of what ComfyUI does with a prompt.
The prompt builder follows these notes in Video. We have not yet compared builder prompts with plain ones.

H3 video was trained on long, labelled prompts. MiniMax's hosted service rewrites every short prompt into
that form first. ComfyUI does not: it passes on what you type. The builder writes the form for you.

## All video types

- Write in English. Keep speech, and words that appear on screen, in their own language.
- Describe what can be seen or heard, in order. Leave out plot summaries and feelings.
- Give each shot its framing, who is where, what they do, how the camera moves, and what is said.
- Start a new shot only when it shows something new. If only the distance changes, move the camera instead.
- For the camera, say how it moves, how far and how fast: "The camera pushes in with small amplitude at
  slow speed toward the letter."
- Describe a speaker once, with their voice ("the young woman with a quiet, breathy voice"), and use the
  same words each time. The builder numbers speakers (S1), (S2) in the order they first speak.
- Put words that appear on screen in "double quotes".
- Sounds are places, objects and movement. Speech belongs in the shot.
- For music, name instruments, speed and volume. "Sad music" gives the model nothing to play.
- MiniMax lists Arabic, Chinese, English, French, German, Italian, Japanese, Korean, Portuguese, Russian and
  Spanish as stable for speech. Other languages work to varying degrees.

## Text to Video, First frame, First + last frame

The prompt has three parts: `integrated_multimodal_description` (the shots), `overall_soundscape` and
`non_diegetic_music`. Shots after the first start with the time of the cut, as in `[Shot 2] At 00:02.500,`.

- **First frame**: the prompt opens with a fixed line that ties `<Picture 1>` to 0.00 seconds. Describe what
  happens next, not what the picture already shows.
- **First + last frame**: the opening line also says when the last picture lands. That is the real end of
  the video: 5 s becomes 124 frames, so the line says 5.17. If you change the length afterwards, use the
  builder again. Describe how one picture becomes the other. One shot works best.

## References

The prompt has six parts: what each reference is, a summary, what is kept, the shots, the sounds and the
music. The tags mean different things:

- `<Subject N>` is someone or something to show: a person, a place, an outfit, a movement, a style. Several
  pictures can show the same subject.
- `<Picture N>` on its own is a whole picture used as the first or last frame.
- `<Video N>` on its own is a clip to edit, to continue, or to take the camera moves and pacing from.
- `<Audio N>` is a sound: a voice to copy, music, or a whole soundtrack. A clip's own sound counts as one
  too, and is numbered before your separate sound files.

Put a subject's tag in every shot where it appears. To edit a clip, match its length and shape, say what is
different, and say what must stay the same. MiniMax suggests 350 to 500 words for the shots of a new video.

## Sources

- MiniMax's guide for text and frames:
  https://github.com/MiniMax-AI/MiniMax-H3/blob/main/skills/h3-prompt-writing/references/base-en.txt
- MiniMax's guide for references and edits:
  https://github.com/MiniMax-AI/MiniMax-H3/blob/main/skills/h3-prompt-writing/references/ref-en.txt
- ComfyUI's H3 video documentation: https://docs.comfy.org/tutorials/video/minimax/minimax-h3-native
