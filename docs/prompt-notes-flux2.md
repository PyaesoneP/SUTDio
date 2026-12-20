# Writing prompts for FLUX.2 Klein

Our own summary of the public advice from Black Forest Labs (BFL), plus what we saw in testing.
The prompt builder follows these notes when a FLUX.2 model is selected.

## New images

- Write sentences, not keyword lists. FLUX.2 Klein does not expand or improve your prompt.
- Put the main subject and what it is doing first. Earlier words count for more.
- Then the setting, the details, and the light.
- Describe the light carefully: where it comes from, how soft it is, how warm it is, and what it
  does to surfaces. BFL says it affects quality more than anything else.
- Put words that should appear in the picture in quotation marks, and say where they go and how
  they look. Keep them short, and check the spelling in the result.
- End with the style, for example "Style: naturalistic photograph."
- 30 to 80 words suits most pictures. Go longer only when each detail adds something visible.
- There are no negative prompts. Describe what should be there: "an empty street", not "no people".

## Editing pictures

- Give an instruction: what changes, and what it becomes. "Change the mug from red to cobalt blue."
- Skip describing the picture. The model can already see it.
- Call pictures "image 1", "image 2", in the order they appear in the prompt box. Klein takes up to four.
- With several pictures, say what each one is for: "Use the lamp from image 2 in the room in image 1."
- Be exact about position. In our tests "on the table" put a lamp inside a mug, while "on the right
  side of the table, next to the books" worked.
- Name what must stay the same.
- Mention only what you want to see. In our tests, describing the light on an added lamp switched it on,
  even when the prompt said it was off. Leaving the light out worked better.
- Avoid vague requests such as "make it better" or "fix the lighting".

## Sources

- BFL prompt reference, FLUX.2 [klein] section: https://docs.bfl.ai/guides/prompting_unified_reference
- BFL FLUX.2 image editing: https://docs.bfl.ai/flux_2/flux2_image_editing
- BFL's earlier FLUX.2 [klein] prompting guide, no longer on its site, archived 20 April 2026:
  http://web.archive.org/web/20260420011101/https://docs.bfl.ai/guides/prompting_guide_flux2_klein
