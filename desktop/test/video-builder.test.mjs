// The Prompt Builder in Video: MiniMax's prompt formats, reference numbering, and the warnings.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const app = fs.readFileSync(new URL("../../static/app.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../../static/index.html", import.meta.url), "utf8");
const between = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a)));
const source = between("const shapeOf", "const isMode") + between("const BLD_TYPES", "function renderBuilder") + between("function vidMatch", "function renderVRefs")
  + between("function frameCount", "function updateDuration") + between("function staleEnd", "function tagsForMode");

const file = (filename) => ({ filename, type: "input" });
function builder(vmode, draft = {}, { img = [], vid = [], aud = [], sec = 5, soundtrack = true } = {}) {
  const form = { vmode, vSec: sec, vFps: 24, vAudio: true, refVidAudio: soundtrack, prompt: "" };
  const S = { mode: "video", bld: {}, lists: { refImg: img.map(file), refVid: vid.map(file), refAud: aud.map(file) } };
  const api = new Function("S", "val", "radio", "save", "flux2Klein4B", "mossImage", "IMG_MODES", "$", `${source}
    return { assemblePrompt, vidDraft, vidWarning, bldState, bldKey, bldExamples, bldFollowTags, bldRefs, staleEnd, VID_CAMERA, vidMatch, vidLength, frameCount };`)(
    S, (id) => form[id], (name) => form[name], () => {}, () => false, () => false, ["t2i", "i2i", "multi"],
    () => ({ options: ["16:9", "9:16", "1:1", "4:3", "3:4", "custom"].map((value) => ({ value })) }));
  S.bld[api.bldKey()] = api.vidDraft(draft);
  const warn = () => api.vidWarning(api.bldState(), api.assemblePrompt());
  return { ...api, S, form, draft: S.bld[api.bldKey()], write: api.assemblePrompt, warn };
}
const write = (...args) => builder(...args).write();
const section = (text, name) => text.match(new RegExp(`(?:^|\\n\\n)${name}:\\n([\\s\\S]*?)(?=\\n\\n|$)`))?.[1];

test("Text to Video writes the three labelled parts with shots, camera and speech", () => {
  assert.equal(write("t2v", {
    style: "live-action, cinematic", sound: "steady rain on a tin roof", music: "",
    shots: [
      { frame: "a medium-wide shot", what: "a baker opens the shutters", cam: "push", size: "small", speed: "slow", to: "the counter.",
        lines: [{ who: "a middle-aged baker with a raspy voice", say: "says", words: "First batch of the morning." }] },
      { at: 2.5, frame: "a close-up", what: "steam rises from the bread", cam: "static",
        lines: [{ who: "a young customer", say: "whispers", how: "with a smile", lang: "French", words: "Enfin !" },
          { who: "A middle-aged baker with a raspy voice", say: "voiceover", words: "I  still remember\nthat road." }] },
    ],
  }), "integrated_multimodal_description: [Shot 1] Live-action, cinematic, a medium-wide shot. A baker opens the shutters. "
    + "The camera pushes in with small amplitude at slow speed toward the counter. "
    + "The middle-aged baker with a raspy voice (S1) says: <d>[English] First batch of the morning.</d> "
    + "[Shot 2] At 00:02.500, the camera cuts to a close-up. Steam rises from the bread. The camera holds a static shot. "
    + "The young customer (S2) whispers with a smile: <d>[French] Enfin !</d> "
    + "The middle-aged baker with a raspy voice (S1) says in an off-screen voiceover: <d>[English] I still remember that road.</d> while their lips remain completely closed."
    + "\n\noverall_soundscape: Steady rain on a tin roof.\n\nnon_diegetic_music: N/A");
});

test("an empty draft writes nothing, and empty sound still asks for some", () => {
  for (const vm of ["t2v", "first", "firstlast", "ref"]) assert.equal(write(vm, {}, { img: ["a.png"] }), "", vm);
  const text = write("t2v", { shots: [{ what: "a kite climbs" }] });
  assert.match(text, /^integrated_multimodal_description: \[Shot 1\] A kite climbs\.\n\noverall_soundscape: Natural sound .+\.\n\nnon_diegetic_music: N\/A$/);
  assert.match(write("t2v", { shots: [{ what: "a kite climbs" }], sound: "silence", music: "no music" }), /soundscape: N\/A\n\nnon_diegetic_music: N\/A$/);
});

test("the frame types open with MiniMax's fixed line, and the last frame lands when the video really ends", () => {
  const shots = [{ what: "she stands up" }, { at: 2, what: "she sits down" }];
  assert.ok(write("first", { shots }).startsWith("For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\nintegrated_multimodal_description: [Shot 1] "));
  const both = write("firstlast", { shots });
  assert.ok(both.startsWith("How the reference pictures align with the target video \u2014 Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; "
    + "Picture 2 (from Shot 2) aligns with the 5.17-second mark of the target video.\n\n"), both);
  assert.match(both, /She sits down\. By the end, .+ established by Picture 2\.\n\noverall/);
  assert.match(write("firstlast", { shots }, { sec: 10 }), /aligns with the 10\.13-second mark/);
});

test("the composer notices when the length no longer matches the prompt's last frame", () => {
  const b = builder("firstlast", { shots: [{ what: "she stands up" }] });
  b.form.prompt = b.write();
  assert.equal(b.staleEnd(), "");
  b.form.vSec = 8;
  assert.match(b.staleEnd(), /5\.17 s, but the video is now 8\.00 s/);
  b.form.prompt = "a kite climbs";
  assert.equal(b.staleEnd(), "");
});

const CAFE = { summary: "shows <Subject 1> greeting a guest in <Subject 2>", style: "a warm sitcom look",
  next: { img: [{ what: "a young woman with long hair" }, { role: "view" }, { what: "small café" }], vid: [{ what: "the walk of the man", rel: "transfer", detail: "his walk is given to <Subject 1>" }],
    aud: [{ role: "voice", who: "<Subject 1>" }, { role: "music" }] },
  shots: [{ frame: "a medium shot", what: "<Subject 1> stands in <Subject 2>", lines: [{ who: "<Subject 1>", say: "says", how: "with light annoyance", words: "Hey!" }] },
    { at: 3, what: "<Subject 1> walks like <Subject 3>" }] };

test("References writes the six sections in MiniMax's order, with its labels and markers", () => {
  const b = builder("ref", CAFE, { img: ["her.png", "her-side.png", "cafe.png"], vid: ["walk.mp4"], aud: ["voice.wav", "song.mp3"] });
  const text = b.write();
  assert.deepEqual([...text.matchAll(/^(\w+):$/gm)].map((m) => m[1]),
    ["subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"]);
  assert.equal(section(text, "subject_definitions"), [
    "<Subject 1> is the young woman in <Picture 1> and <Picture 2> with long hair.",
    "<Subject 2> is the small café in <Picture 3>.",
    "<Subject 3> is the walk of the man in <Video 1>.",
    "<Audio 2> is the voice-timbre reference for <Subject 1> (S1).",
    "<Audio 3> is the background music of the target video."].join("\n"));
  assert.equal(section(text, "summary"), "[reference generation + audio reuse + audio reference] The target video shows <Subject 1> greeting a guest in <Subject 2>.");
  assert.equal(section(text, "retention_analysis"), [
    "<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - kept as in <Picture 1> and <Picture 2>.",
    "<Subject 2> (appears in [Shot 1]): fully_preserved - kept as in <Picture 3>.",
    "<Subject 3> (appears in [Shot 2]): attribute_transfer - his walk is given to <Subject 1>.",
    "<Audio 2>: reference - <Subject 1> follows the voice timbre and delivery of <Audio 2> without copying the original signal.",
    "<Audio 3>: partially_copy - <Audio 3> is reused as the music, with the other sounds of the video added to it."].join("\n"));
  assert.equal(section(text, "detailed_description"), [
    "The visual style of the target video is a warm sitcom look.",
    "[Shot 1] A medium shot. <Subject 1> stands in <Subject 2>. <Subject 1> (S1) says in the voice referenced from <Audio 2> with light annoyance: <d>[English] Hey!</d>",
    "[Shot 2] At 00:03.000, the camera cuts to a new view. <Subject 1> walks like <Subject 3>."].join("\n"));
  assert.equal(section(text, "non_diegetic_music"), "<Audio 3> is directly reused as the complete audience-only score.");
  assert.equal(b.warn(), null);
});

test("editing a clip keeps its own sound unless told otherwise, and says so in every section", () => {
  const draft = { summary: "The red jacket is now dark green", next: { vid: [{ role: "edit", detail: "the people and the room" }] }, shots: [{ what: "the jacket is dark green" }] };
  const text = write("ref", draft, { vid: ["clip.mp4"] });
  assert.equal(section(text, "subject_definitions"), "<Video 1> is the source video for the target video edit.\n<Audio 1> is the synchronized audio track of <Video 1> and is reused in the target video.");
  assert.equal(section(text, "summary"), "[video editing + audio reuse] The target video is an edited version of <Video 1>. The red jacket is now dark green.");
  assert.match(section(text, "retention_analysis"), /^<Video 1> \(source video\): partially_preserved - these stay as they are: the people and the room\.\n<Audio 1>: fully_copy - <Audio 1> is reused 1:1/);
  assert.match(text, /The visual style matches <Video 1>\.\n\[Shot 1\] The shot follows the action, camera movement and timing of <Video 1>/);
  // New sound on top means the track is no longer copied whole.
  assert.match(write("ref", { ...draft, sound: "a dog barks" }, { vid: ["clip.mp4"] }), /<Audio 1>: partially_copy/);
  assert.doesNotMatch(write("ref", draft, { vid: ["clip.mp4"], soundtrack: false }), /<Audio/);
});

test("a clip's track is not a full copy when another sound joins it", () => {
  for (const role of ["voice", "music", "tune", "track"]) {
    const draft = { summary: "the jacket is now green", next: { vid: [{ role: "edit" }], aud: [{ role }] }, shots: [{ what: "the jacket is green" }] };
    const text = write("ref", draft, { vid: ["clip.mp4"], aud: ["extra.wav"] });
    assert.match(text, /\n<Audio 1>: partially_copy - /, role);
    assert.doesNotMatch(text, /fully_copy|complete final audio track|whole audio track|complete audio track/, role);
  }
  const alone = write("ref", { summary: "the jacket is now green", next: { vid: [{ role: "edit" }], aud: [{ role: "none" }] }, shots: [{ what: "the jacket is green" }] }, { vid: ["clip.mp4"], aud: ["extra.wav"] });
  assert.match(alone, /\n<Audio 1>: fully_copy - /);
});

test("matching a clip picks the longest length H3 can fill from it", () => {
  const b = builder("ref"), match = (dur, w = 1920, h = 1080) => b.vidMatch({ dur, w, h });
  // ComfyUI cuts a clip down to 17k+5 frames, so a longer video would have no source for its last frames.
  for (const [dur, frames] of [[2.5, 56], [7, 158], [5.17, 124], [124 / 24, 124], [15, 345], [40, 362], [0.5, 22]]) {
    const m = match(dur);
    assert.equal(m.frames, frames, `${dur} s`);
    assert.equal(b.frameCount(+m.vSec), frames, `the slider at ${m.vSec} s`);
    assert.ok(m.vSec >= 0.5 && m.vSec <= 15 && Number.isInteger(m.vSec * 4), m.vSec);
  }
  assert.equal(match(5, 270, 480).vAspect, "9:16");
  assert.equal(b.vidMatch({ w: 10, h: 10 }), null);
});

test("times stay on H3's own 24 fps, and another output rate is explained", () => {
  const b = builder("firstlast", { shots: [{ what: "she stands up" }] });
  assert.equal(b.vidLength(), "The video is 5.17 s long.");
  b.form.vFps = 30;
  assert.match(b.write(), /aligns with the 5\.17-second mark/);
  assert.match(b.vidLength(), /^The video is 5\.17 s long at H3's 24 fps\. .+ 30 fps, .+ 4\.13 s.+sound/);
  b.form.vAudio = false;
  assert.doesNotMatch(b.vidLength(), /sound/);
});

test("first and last frames, continuing a clip, and styles use their own wording", () => {
  const text = write("ref", { shots: [{ what: "<Subject 1> looks up" }, { at: 2, what: "<Subject 1> leaves" }],
    next: { img: [{ role: "first", what: "a woman by a window" }, { role: "last" }, { what: "the woman" }, { role: "style", what: "loose ink lines" }], vid: [{ role: "camera" }] } },
    { img: ["a.png", "b.png", "c.png", "d.png"], vid: ["pan.mp4"], soundtrack: false });
  assert.match(text, /^subject_definitions:\n<Subject 1> is the woman in <Picture 3>\.\n<Subject 2> is the visual style of <Picture 4>: loose ink lines\.\n<Picture 1> is the first frame of \[Shot 1\], showing a woman by a window\.\n<Picture 2> is the last frame of \[Shot 2\]\.\n<Video 1> is the reference for the camera/);
  assert.match(text, /\[keyframe completion \+ reference generation\] The target video shows <Subject 1>\./);
  assert.match(text, /\nThe visual style follows <Subject 2>\.\n\[Shot 1\] The shot begins from <Picture 1>\. The camera movement, cuts and pacing follow <Video 1>\. <Subject 1> looks up\./);
  assert.match(text, /<Subject 1> leaves\. The shot ends on <Picture 2>\./);
  assert.match(write("ref", { next: { vid: [{ role: "continue" }] }, shots: [{ what: "she leaves" }] }, { vid: ["a.mp4"], soundtrack: false }),
    /\[video continuation\] The target video continues <Video 1>\.[\s\S]+The shot continues directly from the end of <Video 1>\. She leaves\./);
});

test("tags in the text follow their reference when the numbers move", () => {
  const b = builder("ref", { summary: "shows <Subject 1> and <Subject 2>", next: { img: [{ what: "a woman" }], vid: [{ what: "a dog" }] },
    shots: [{ what: "<Subject 2> runs to <Subject 1>", to: "<Subject 2>", lines: [{ who: "<Subject 1>", words: "Good dog." }] }] }, { img: ["her.png"], vid: ["dog.mp4"], soundtrack: false });
  const sync = () => { b.bldFollowTags(b.draft); return b.draft.shots[0].what; };
  assert.equal(sync(), "<Subject 2> runs to <Subject 1>");
  // A second picture takes number 2, so the dog becomes 3.
  b.S.lists.refImg.push(file("park.png"));
  assert.equal(sync(), "<Subject 3> runs to <Subject 1>");
  assert.equal(b.draft.shots[0].to, "<Subject 3>");
  // Reordering the pictures: the woman is now the second.
  b.S.lists.refImg.reverse();
  assert.equal(sync(), "<Subject 3> runs to <Subject 2>");
  assert.equal(b.draft.shots[0].lines[0].who, "<Subject 2>");
  // Using the park as the first frame frees its number.
  Object.values(b.draft.notes).find((n) => !n.what).role = "first";
  assert.equal(sync(), "<Subject 2> runs to <Subject 1>");
  // Removing the woman: her tag must not turn into the dog's.
  b.S.lists.refImg.pop();
  assert.equal(sync(), "<Subject 1> runs to <Subject ?>");
  assert.match(b.warn(), /<Subject \?> .+ gone/);
});

test("a removed reference leaves <Subject ?>, even when no other number moves", () => {
  const text = "<Subject 1> hands <Subject 2> to a friend";
  const b = builder("ref", { shots: [{ what: text }] }, { img: ["her.png", "cup.png"] });
  const sync = () => { b.bldFollowTags(b.draft); return b.draft.shots[0].what; };
  assert.equal(sync(), text);
  b.S.lists.refImg.pop();
  assert.equal(sync(), "<Subject 1> hands <Subject ?> to a friend");
  // The next picture also gets number 2, and must not slip into the old text.
  b.S.lists.refImg.push(file("dog.png"));
  assert.equal(sync(), "<Subject 1> hands <Subject ?> to a friend");
  assert.match(b.warn(), /<Subject \?> .+ gone/);
  // Swapped in one step, the new picture takes over the number on purpose.
  const swap = builder("ref", { shots: [{ what: text }] }, { img: ["her.png", "cup.png"] });
  swap.bldFollowTags(swap.draft);
  swap.S.lists.refImg.splice(1, 1, file("mug.png"));
  swap.bldFollowTags(swap.draft);
  assert.equal(swap.draft.shots[0].what, text);
});

test("another view of a subject can come and go without breaking the subject's tag", () => {
  const make = () => {
    const b = builder("ref", { shots: [{ what: "<Subject 1> walks into <Subject 2>" }], next: { img: [{ what: "a woman" }, { role: "view" }, { what: "a café" }] } }, { img: ["her.png", "side.png", "cafe.png"] });
    b.sync = () => { b.bldFollowTags(b.draft); return b.draft.shots[0].what; };
    assert.equal(b.sync(), "<Subject 1> walks into <Subject 2>");
    return b;
  };
  const side = make();
  side.S.lists.refImg.splice(1, 1);
  assert.equal(side.sync(), "<Subject 1> walks into <Subject 2>");
  // Without the main picture, the other view still shows her. It must not become a view of the café.
  const main = make();
  main.S.lists.refImg.splice(0, 1);
  assert.equal(main.sync(), "<Subject 1> walks into <Subject 2>");
  assert.deepEqual(main.bldRefs(main.draft).map((r) => [r.asset.filename, r.role, r.subject]), [["side.png", "subject", "<Subject 1>"], ["cafe.png", "subject", "<Subject 2>"]]);
});

test("replacing every reference leaves the text alone", () => {
  const b = builder("ref", { shots: [{ what: "<Subject 1> waves" }] }, { img: ["a.png"] });
  b.bldFollowTags(b.draft);
  b.S.lists.refImg = [file("b.png")];
  b.bldFollowTags(b.draft);
  assert.equal(b.draft.shots[0].what, "<Subject 1> waves");
});

test("the preview warns about shot times, missing tags and unused subjects", () => {
  const at = (...times) => builder("t2v", { shots: [{ what: "a" }, ...times.map((t) => ({ at: t, what: "b" }))] }).warn();
  assert.equal(at(2, 4), null);
  assert.match(at(6), /Shot 2 starts at 6 s, but the video is 5\.17 s/);
  assert.match(at(3, 2), /Shot 3 has to start after Shot 2, which starts at 3 s/);
  assert.match(at(""), /Shot 2 has to start after the video begins/);
  assert.match(builder("t2v", { shots: [{ what: "<Picture 1> moves" }] }).warn(), /mentions <Picture 1>, but this video type/);
  assert.equal(builder("first", { shots: [{ what: "<Picture 1> moves" }] }).warn(), null);
  assert.match(builder("ref", { shots: [{ what: "<Subject 2> waves" }] }, { img: ["a.png"] }).warn(), /mentions <Subject 2>, but no reference/);
  assert.match(builder("ref", { shots: [{ what: "someone waves" }] }, { img: ["a.png"] }).warn(), /<Subject 1> is not in any shot yet/);
});

test("every example writes a clean prompt with no warning once its references are there", () => {
  for (const vm of ["t2v", "first", "firstlast", "ref"]) {
    const list = builder(vm).bldExamples();
    assert.ok(list.length > 1, vm);
    for (const x of list) {
      const n = (k) => Array.from({ length: x.next?.[k]?.length || 0 }, (_, i) => `${k}${i}`);
      const b = builder(vm, structuredClone(x), { img: n("img"), vid: n("vid"), aud: n("aud") }), text = b.write();
      assert.doesNotMatch(text, /undefined|null|NaN|\.\.|  |the the/, x.label);
      assert.equal(b.warn(), null, x.label);
      if (vm !== "ref") assert.match(text, /integrated_multimodal_description: \[Shot 1\] [\s\S]+\n\noverall_soundscape: .+\n\nnon_diegetic_music: .+$/, x.label);
    }
  }
});

test("a damaged saved draft still opens", () => {
  const { vidDraft } = builder("ref");
  for (const bad of [null, [], "x", { shots: "x", notes: [], next: 3, tags: 1 }, { shots: [null, { lines: [1, { who: "a" }] }], notes: { a: null, b: { what: "c" } } }]) {
    const d = vidDraft(bad);
    assert.ok(d.shots.length && d.shots.every((s) => Array.isArray(s.lines) && s.lines.every((l) => l.lang === "English")));
    assert.ok(Object.values(d.notes).every((n) => n.rel === "full"));
  }
});

test("the sheet has the button in every mode and the notes it opens", () => {
  assert.doesNotMatch(html.match(/<button[^>]*id="bldBtn"[^>]*>/)[0], /data-show/);
  assert.ok(fs.existsSync(new URL("../../docs/prompt-notes-video.md", import.meta.url)));
});
