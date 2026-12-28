/* SUTDio browser side. Builds ComfyUI API graphs for MiniMax H3, FLUX.2 Klein and MOSS-Image models,
   native MiniMax H3 nodes for video, queues them through the /comfy proxy and tracks progress over
   the websocket. Form state, uploaded inputs and results persist in localStorage. */
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const CID = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
const LS = 'h3studio.';  // localStorage prefix
const MB = 1024 * 1024;
const IMG_MODES = ['t2i', 'i2i', 'multi'];
const KEY_MOD = /mac|iphone|ipad/i.test(navigator.userAgent) ? '⌘' : 'Ctrl';   // hint keys follow the platform, like native apps
const DEFAULTS = {
  img: { steps: 50, sampler: 'er_sde', scheduler: 'simple', prefix: 'h3studio/img' },
  video: { steps: 20, sampler: 'res_multistep', scheduler: 'simple', prefix: 'video/h3studio' },
};
const NODES = ['H3StudioModels', 'H3StudioEdit', 'H3StudioGenerate', 'H3StudioRender', 'UNETLoader', 'UnetLoaderGGUF',
  'CLIPLoader', 'VAELoader', 'KSamplerSelect', 'BasicScheduler', 'LoraLoaderModelOnly', 'MiniMaxH3ReferenceToVideo', 'KSampler',
  'CFGGuider', 'Flux2Scheduler', 'EmptyFlux2LatentImage', 'CLIPTextEncode', 'ConditioningZeroOut', 'RandomNoise',
  'SamplerCustomAdvanced', 'VAEDecode', 'SkipLayerGuidanceDiTSimple', 'TextEncodeMOSSImageEdit', 'MOSSImageControl',
  'LoadMoGeModel', 'TextGenerateV2', 'ConcatenateVideo'];
const IMG_CKPT = 'minimax_h3_image_pruned_int8_convrot.safetensors';
const isFlux2KleinName = name => /(?:^|\/)flux-2-klein-(?:base-)?4b(?:-fp8)?\.safetensors$/i.test(name);
const isFlux2BaseName = name => /(?:^|\/)flux-2-klein-base-4b(?:-fp8)?\.safetensors$/i.test(name);
const isFlux2DistilledName = name => /(?:^|\/)flux-2-klein-4b(?:-fp8)?\.safetensors$/i.test(name);
const isMossName = name => /(?:^|\/)moss_image_(?:sft|base)_[^/]*\.safetensors$/i.test(name);
// Explicit profile the user picked in the prompt box, or null for Auto. An explicit
// profile is what makes a renamed adopted checkpoint usable: the filename no longer
// has to say which model family the file belongs to.
const explicitProfile = () => {
  const p = val('profile');
  return p in PROFILE_LABELS ? p : null;
};
const profileForName = name => isFlux2BaseName(name) ? 'flux2-base'
  : isFlux2DistilledName(name) ? 'flux2-distilled'
  : isMossName(name) ? 'moss'
  : isH3ModelName(name) ? 'h3' : null;
const PROFILE_LABELS = { h3: 'MiniMax H3', 'flux2-distilled': 'FLUX.2 Klein 4B distilled', 'flux2-base': 'FLUX.2 Klein 4B base', moss: 'MOSS-Image' };
// The installed checkpoint to load for a profile, or null when none has a name that says so.
const checkpointForProfile = p => {
  const files = opts('UNETLoader', 'unet_name').filter(n => profileForName(n) === p);
  return files.find(n => n === IMG_CKPT) || files.find(n => /h3_image/i.test(n)) || files[0] || null;
};
// True when the filename says the selected checkpoint is not the model that was picked.
const modelContradictsProfile = () => {
  const named = profileForName(val('model'));
  return Boolean(explicitProfile() && named && named !== explicitProfile());
};
const modelProfile = () => explicitProfile() || profileForName(val('model'));
const syncLastModel = () => { S.lastModel = val('model'); S.lastProfile = modelProfile(); };
const isFlux2Profile = p => p === 'flux2-distilled' || p === 'flux2-base';
// H3 runs large canvases with its own nodes; FLUX.2 and MOSS-Image are the compact families:
// 1 MP by default, the FLUX.2 VAE, and pictures called "image 1".
const profileFamily = p => isFlux2Profile(p) ? 'flux2' : p === 'moss' ? 'moss' : 'h3';
const isCompactProfile = p => profileFamily(p) !== 'h3';
const isProfileFamilyChange = (previousProfile, nextProfile) =>
  Boolean(previousProfile) && profileFamily(previousProfile) !== profileFamily(nextProfile);
const isH3ModelName = name => /h3|fl2va|minimax/i.test(name);
// The image-only checkpoints cannot make video, so Video never lists them.
const isH3VideoModelName = name => /h3/i.test(name) && !/h3_image/i.test(name);
// H3 has two video checkpoints: ref2va for References, fl2va for text and first or last frames.
// A name that says neither (a renamed or merged file) is offered for both.
const fitsVideoType = (name, vm) => !(vm === 'ref' ? /fl2v/i : /ref2v/i).test(name);
const asVideoType = (name, vm) => vm === 'ref' ? name.replace(/fl2v/i, 'ref2v') : name.replace(/ref2v/i, 'fl2v');
/* The H3 Studio nodes' own shapes. ComfyUI's built-in H3 nodes take a plain width and height and
   list none, and the setup wizard installs only those. */
const H3_ASPECTS = ['1:1 square', '4:5 portrait', '3:4 portrait', '2:3 portrait', '9:16 portrait',
  '16:9 landscape', '3:2 landscape', '4:3 landscape', '21:9 ultrawide', 'custom pixels'];
const h3Aspects = m => {
  const listed = opts(m === 't2i' ? 'H3StudioGenerate' : 'H3StudioEdit', 'aspect_ratio');
  return listed.length ? listed : m === 't2i' ? H3_ASPECTS : ['source image', ...H3_ASPECTS];
};
const isSupportedImageModelName = name => isH3ModelName(name) || isFlux2KleinName(name) || isMossName(name);
const isFlux2VaeName = name => /(?:^|\/)flux2-vae[^/]*\.safetensors$/i.test(name);
const isH3VaeName = name => /minimax_h3/i.test(name);
const isH3TextEncoderName = name => /minimax|qwen3vl/i.test(name);
const isFlux2TextEncoderName = name => /(?:^|\/)qwen_3_4b[^/]*\.safetensors$/i.test(name);
const isMossTextEncoderName = name => /(?:^|\/)qwen3\.5_9b[^/]*\.safetensors$/i.test(name);
// Other Qwen3.5 9B versions may sort before the official file, which is the one the defaults were tested with.
const defaultMossTextEncoder = names => names.find(n => /qwen3\.5_9b_w4a8_gptq\.safetensors$/i.test(n)) || names.find(isMossTextEncoderName);
const textEncoderFamily = name => isH3TextEncoderName(name) ? 'h3' : isFlux2TextEncoderName(name) ? 'flux2'
  : isMossTextEncoderName(name) ? 'moss' : null;
// A LoRA only works on the model it was trained for, and ComfyUI's list gives nothing but filenames.
const LORA_FAMILIES = {
  h3: /minimax[-_ ]?h3|(?:^|[^a-z0-9])h3(?!\d)/i,
  flux2: /(?:^|[^a-z0-9])flux|klein[-_ ]?(?:base[-_ ]?)?[49]b/i,
  moss: /moss[-_ ]?image|(?:^|[^a-z0-9])moss(?![a-z])/i,
};
// Adapters the MOSS-Image graph loads by itself, so they never belong in the LoRA stack.
const MOSS_ADAPTERS = { edit: /moss[-_]?image[-_]?edit/i, control: /moss[-_]?image[-_]?colou?r[-_]?depth/i };
const isMossAdapterName = name => Object.values(MOSS_ADAPTERS).some(re => re.test(name));
const isFlux2DefaultSampling = (steps, sampler) => [4, 20].includes(Number(steps)) && sampler === 'euler';
const officialImage = () => /h3_image/i.test(val('model'));
// Video always builds an H3 graph, so a FLUX.2 profile picked in an image mode
// must not leak into video loader or LoRA handling.
const flux2Klein4B = () => S.mode !== 'video' && isFlux2Profile(modelProfile());
const flux2Distilled = () => modelProfile() === 'flux2-distilled';
const mossImage = () => S.mode !== 'video' && modelProfile() === 'moss';
const imageFamily = () => flux2Klein4B() ? 'flux2' : mossImage() ? 'moss' : 'h3';
const compactImage = () => imageFamily() !== 'h3';
// Most LoRA names mention no model, so those are offered for every one rather than hidden from the right one.
const loraFits = name => {
  const named = Object.keys(LORA_FAMILIES).filter(f => LORA_FAMILIES[f].test(name));
  return (!named.length || named.includes(imageFamily())) && !isMossAdapterName(name);
};
// Both BFL and the MOSS-Image edit adapter document up to four pictures; H3 takes as many as the slots allow.
const COMPACT_MAX_PICTURES = 4;
/* MOSS-Image settings from ComfyUI's official templates, one set per task. `slg` is skip-layer
   guidance: the layer left out of the negative pass, and the share of the run it applies to. */
const MOSS_TASKS = {
  t2i: { steps: 25, sampler: 'er_sde', scheduler: 'simple', cfg: 2.5, slg: ['22', 0.5] },
  control: { steps: 25, sampler: 'er_sde', scheduler: 'simple', cfg: 3, slg: ['24', 1] },
  edit: { steps: 30, sampler: 'euler', scheduler: 'normal', cfg: 4, slg: ['22', 1] },
};
const MOSS_NEGATIVE = 'nsfw, worst quality, bad anatomy, watermark, jpeg artifact';
/* What Text to Image follows: the shape of a picture, a map of colour regions, or nothing. */
function mossControl() {
  const picture = val('ctlKind') === 'idea' ? null : S.lists?.control?.[0], regions = S.lists?.regions?.[0];
  return picture || regions ? { kind: val('ctlKind'), picture, regions } : null;
}
const mossTask = () => S.mode !== 't2i' ? 'edit' : mossControl() ? 'control' : 't2i';
const isMossDefaultSampling = (steps, sampler) =>
  Object.values(MOSS_TASKS).some(t => t.steps === Number(steps) && t.sampler === sampler);
function setMossDefaults() {
  const t = MOSS_TASKS[S.mossTask = mossTask()];
  setVal('steps', t.steps); setVal('sampler', t.sampler); setVal('scheduler', t.scheduler); setVal('mossCfg', t.cfg);
}
const pictureLimit = key => {
  const max = +$(`[data-list="${key}"]`).dataset.max;
  return key === 'multi' && compactImage() ? Math.min(max, COMPACT_MAX_PICTURES) : max;
};
// H3 reads <Picture N> tags. The compact models refer to pictures as "image 1", "image 2".
const pictureRef = n => compactImage() ? `image ${n}` : `<Picture ${n}>`;
function setFlux2Defaults() {
  setVal('steps', flux2Distilled() ? 4 : 20);
  setVal('sampler', 'euler');
  setVal('scheduler', 'simple');
}
function samplingProfileForProfiles(previousProfile, nextProfile, previousSteps, previousSampler, mode = 't2i', nextModel = '') {
  if (mode === 'video' || !nextProfile) return null;
  const from = previousProfile ? profileFamily(previousProfile) : null, to = profileFamily(nextProfile);
  const hadDefaults = from === 'flux2' ? isFlux2DefaultSampling(previousSteps, previousSampler)
    : from === 'moss' && isMossDefaultSampling(previousSteps, previousSampler);
  if (to === 'flux2' && (from !== 'flux2' || hadDefaults)) return 'flux2';
  if (to === 'moss' && from !== 'moss') return 'moss';
  if (to === 'h3' && hadDefaults) return /h3_image/i.test(nextModel) ? 'h3-official' : 'h3-custom';
  return null;
}

const S = {
  mode: 't2i', info: {}, comfy: '', online: false, runs: [], byId: {}, ws: null, active: null, sending: 0, early: [],
  loras: [], bld: null, promptSource: 'raw', lastModel: null, lastProfile: null,
  mpChosen: false, prevH3Mp: null,
  layout: [], layoutSel: -1, expanded: null, mossTask: null,
  lists: { i2i: [], multi: [], control: [], regions: [], first: [], last: [], refImg: [], refVid: [], refAud: [] },
  guides: [],
  sel: new Set(), gFilter: 'all', gQ: '', gShown: [],
};

/* ───────── storage ───────── */
const shapeOf = x => Array.isArray(x) ? 'array' : x === null ? 'null' : typeof x;
const isObj = x => shapeOf(x) === 'object';
const isMode = m => typeof m === 'string' && Object.hasOwn(MODE_LBL, m);
const isStrs = x => Array.isArray(x) && x.every(v => typeof v === 'string');
// A stored asset (upload or output) is something viewUrl can address.
const validAsset = a => isObj(a) && typeof a.filename === 'string' && ['subfolder', 'type', 'kind'].every(k => a[k] === undefined || typeof a[k] === 'string');
const validGuide = g => isObj(g) && (g.asset == null || validAsset(g.asset));
// A stored run carries what the gallery reads without a guard; any other entry is dropped.
const RUN_STATUS = ['queued', 'running', 'done', 'error'];
const validRun = r => isObj(r) && typeof r.id === 'string' && RUN_STATUS.includes(r.status) && isMode(r.mode)
  && ['prompt', 'summary', 'error', 'vmode', 'info', 'promptSource'].every(k => r[k] == null || typeof r[k] === 'string')
  && (r.loras === undefined || isStrs(r.loras))
  && Array.isArray(r.outputs) && r.outputs.every(validAsset)
  && (r.restore === undefined || (isObj(r.restore) && isMode(r.restore.mode) && isObj(r.restore.lists) && isObj(r.restore.form)));
// Asset lists keep only well-formed entries, and only for the slots the page has.
const cleanLists = lists => Object.fromEntries(Object.entries(isObj(lists) ? lists : {})
  .filter(([k, v]) => Object.hasOwn(S.lists, k) && Array.isArray(v)).map(([k, v]) => [k, v.filter(validAsset)]));
// A form snapshot: values by element id, plus LoRA rows and layout boxes.
const cleanSnap = s => !isObj(s) ? null : {
  ...s, v: isObj(s.v) ? s.v : {},
  loras: Array.isArray(s.loras) ? s.loras.filter(l => isObj(l) && typeof l.name === 'string') : undefined,
  layout: Array.isArray(s.layout) ? s.layout.filter(isObj) : [],
};
/* Stored state comes back only in the shape it was saved in. A value of another shape (a hand
   edit, an older format, another page on this origin) gives the default, so start-up never
   breaks on it. A default of null stands for an object. */
const load = (k, d) => {
  try {
    const v = localStorage.getItem(LS + k); if (!v) return d;
    const x = JSON.parse(v);
    return shapeOf(x) === (d === null ? 'object' : shapeOf(d)) ? x : d;
  } catch { return d; }
};
const save = (k, v) => { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch { /* quota or private mode */ } };

/* ───────── small helpers ───────── */
const val = id => { const el = document.getElementById(id); return el.type === 'checkbox' ? el.checked : el.value; };
const setVal = (id, v) => { const el = document.getElementById(id); if (!el) return;
  if (el.type === 'checkbox') el.checked = !!v; else el.value = v; };
const radio = name => ($(`input[name="${name}"]:checked`) || {}).value;
const r32 = x => Math.max(32, Math.round(x / 32) * 32);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const group = m => (m === 'video' ? 'video' : 'img');
const viewUrl = a => `/comfy/view?filename=${encodeURIComponent(a.filename)}&subfolder=${encodeURIComponent(a.subfolder || '')}&type=${encodeURIComponent(a.type || 'input')}`;
const loaderName = a => (a.type === 'output' || a.type === 'temp')
  ? `${a.subfolder ? a.subfolder + '/' : ''}${a.filename} [${a.type}]`
  : `${a.subfolder ? a.subfolder + '/' : ''}${a.filename}`;
const kindOf = name => /\.(mp4|webm|mkv|mov|avi|gif)$/i.test(name) ? 'video'
  : /\.(wav|mp3|flac|ogg|m4a|aac|opus)$/i.test(name) ? 'audio' : 'image';
const randSeed = () => Math.floor(Math.random() * 2 ** 32);
const icon = (n, cls = 'i') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const fmtS = s => !isFinite(s) || s < 0 ? '—' : s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${Math.round(s)}s`;
const short = (name, n = 28) => { const s = String(name || '').replace(/\.(safetensors|gguf)$/i, '').replace(/^minimax_h3_/i, ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// server.py puts a per-run token in the page; every state-changing call and the websocket carry it,
// so other web pages the student visits cannot drive the local server.
const TOKEN = document.querySelector('meta[name="sutdio-token"]')?.content || '';
const authed = (opts = {}) => ({ ...opts, headers: { ...(opts.headers || {}), 'X-SUTDio-Token': TOKEN } });
async function api(path, opts = {}) {
  const r = await fetch('/comfy/' + path, authed(opts));
  const text = await r.text();
  let body; try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!r.ok) { const e = new Error(body.error?.message || body.error || r.statusText); e.body = body; e.status = r.status; throw e; }
  return body;
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/* ───────── node info → option lists ───────── */
function opts(node, input) {
  const n = S.info[node]; if (!n) return [];
  const spec = n.input?.required?.[input] ?? n.input?.optional?.[input];
  if (!spec) return [];
  if (Array.isArray(spec[0])) return spec[0];
  return spec[1]?.options ?? [];
}
function fill(id, list, preferred) {
  const el = document.getElementById(id), cur = el.value;
  el.innerHTML = list.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
  if (list.includes(cur)) el.value = cur;
  else if (preferred && list.includes(preferred)) el.value = preferred;
}
async function loadInfo() {
  const res = await Promise.all(NODES.map(n => api('object_info/' + n).catch(() => ({}))));
  res.forEach(r => Object.assign(S.info, r));
  fillModeOptions({ applyDefaults: true });
  syncLastModel();
}
const loraFiles = () => ['None', ...opts('LoraLoaderModelOnly', 'lora_name')
  .filter(loraFits)];
const turboLora = () => loraFiles().find(n => /minimax_h3_turbo_v4/i.test(n));

function fillModeOptions({ applyDefaults = false } = {}) {
  const m = S.mode;
  const samplers = opts('KSamplerSelect', 'sampler_name').length ? opts('KSamplerSelect', 'sampler_name') : opts('H3StudioRender', 'sampler_name');
  const schedulers = opts('BasicScheduler', 'scheduler').length ? opts('BasicScheduler', 'scheduler') : opts('H3StudioRender', 'scheduler');
  fill('sampler', samplers, DEFAULTS[group(m)].sampler);
  fill('scheduler', schedulers, 'simple');
  if (m === 'video') {
    const vm = radio('vmode');
    const unet = opts('UNETLoader', 'unet_name').filter(n => isH3VideoModelName(n) && /minimax/i.test(n));
    const gguf = opts('UnetLoaderGGUF', 'unet_name').filter(isH3VideoModelName);
    const models = [...unet, ...gguf].filter(n => fitsVideoType(n, vm));
    // Changing the video type keeps the same build (w6a8, int8…) of the other checkpoint when it is there.
    fill('model', models, [val('model') || load('videoModel', ''), 'minimax_h3_fl2va_pruned_int8_convrot.safetensors']
      .map(n => asVideoType(n, vm)).find(n => models.includes(n)));
    if (val('model')) save('videoModel', val('model'));
    S.modelsFor = vm;
    fill('te', opts('CLIPLoader', 'clip_name').filter(n => /minimax|qwen3vl/i.test(n)));
    const vaes = opts('VAELoader', 'vae_name');
    fill('vae', vaes.filter(n => /minimax_h3_video_vae/i.test(n)), 'minimax_h3_video_vae_fp16.safetensors');
    fill('avae', vaes.filter(n => /minimax_h3_audio_vae/i.test(n)));
    fill('dtype', opts('UNETLoader', 'weight_dtype'), 'default');
  } else {
    // An explicit profile lifts the filename filters so a renamed adopted checkpoint,
    // its text encoder and its VAE all show up under whatever name they were saved as.
    // Auto keeps the filename-based lists, which also keep lookalikes out.
    const explicit = explicitProfile();
    const flux2 = flux2Klein4B(), moss = mossImage(), compact = flux2 || moss;
    const unet = explicit ? opts('UNETLoader', 'unet_name')
      : opts('UNETLoader', 'unet_name').filter(isSupportedImageModelName);
    // The compact models build with UNETLoader only, so GGUF checkpoints never belong in their list.
    const gguf = compact ? [] : explicit ? opts('UnetLoaderGGUF', 'unet_name')
      : opts('UnetLoaderGGUF', 'unet_name').filter(n => /h3/i.test(n));
    const current = val('model');
    const preferred = explicit ? current
      : unet.includes(IMG_CKPT) ? IMG_CKPT
      : unet.includes(current) ? current : unet.find(isFlux2KleinName) || unet[0];
    fill('model', [...unet, ...gguf], preferred);
    // A loader left over from the other family is not a valid default for this
    // profile, even when the unfiltered explicit list still contains it. Clear it
    // so the official-name default below (or the first option) is picked instead.
    if (![null, imageFamily()].includes(textEncoderFamily(val('te')))) setVal('te', '');
    if (compact && isH3VaeName(val('vae'))) setVal('vae', '');
    if (!compact && isFlux2VaeName(val('vae'))) setVal('vae', '');
    const allTe = opts('CLIPLoader', 'clip_name');
    const te = explicit ? allTe
      : allTe.filter(n => flux2 ? /qwen_3_4b/i.test(n) : moss ? isMossTextEncoderName(n) : /minimax|qwen3vl/i.test(n));
    fill('te', te, flux2 ? 'qwen_3_4b.safetensors' : moss ? defaultMossTextEncoder(te) : te.find(isH3TextEncoderName));
    const vaes = opts('VAELoader', 'vae_name');
    const off = unet.includes(val('model')) && /h3_image/i.test(val('model'));
    const vaeList = explicit ? vaes
      : compact ? vaes.filter(isFlux2VaeName)
      : off ? vaes.filter(n => /minimax_h3_image_vae/i.test(n)) : vaes.filter(n => /minimax_h3_video_vae/i.test(n));
    const vaePreferred = compact ? 'flux2-vae.safetensors'
      : off ? 'minimax_h3_image_vae_fp16.safetensors' : 'minimax_h3_video_vae_fp16.safetensors';
    fill('vae', vaeList, vaePreferred);
    fill('avae', vaes.filter(n => /minimax_h3_audio_vae/i.test(n)));
    if (applyDefaults && flux2 && +val('steps') === DEFAULTS.img.steps && val('sampler') === DEFAULTS.img.sampler) setFlux2Defaults();
    if (applyDefaults && moss && +val('steps') === DEFAULTS.img.steps && val('sampler') === DEFAULTS.img.sampler) setMossDefaults();
    // A restored H3 size (the 3 MP default) is stale under a compact model, unless the
    // user chose the size while in this profile (S.mpChosen, persisted in snap()).
    if (applyDefaults && compact && !S.mpChosen && +val('mp') === 3) setVal('mp', 1);
    if (applyDefaults && off && +val('steps') === 50 && val('sampler') === 'er_sde') { setVal('steps', 6); setVal('sampler', 'euler'); setVal('scheduler', 'simple'); }
    const ratios = ['1:1', '16:9', '9:16', '4:3', '3:2', '2:3'];
    const follows = m !== 't2i' || (moss && (S.lists?.control?.length || S.lists?.regions?.length));
    const aspects = compact ? (follows ? ['source image', ...ratios] : ratios)
      : h3Aspects(m);
    fill('aspect', aspects, m !== 't2i' ? 'source image' : compact ? '1:1' : '1:1 square');
  }
  renderLoras();
}

/* ───────── form snapshots (per mode) ───────── */
function snap() {
  const v = {};
  $$('[data-persist]').forEach(el => {
    if (el.type === 'radio') { if (el.checked) v['radio:' + el.name] = el.value; }
    else v[el.id] = el.type === 'checkbox' ? el.checked : el.value;
  });
  // mpChosen and prevH3Mp travel with the form so a FLUX.2 size the user picked
  // survives a reload, and leaving FLUX.2 restores the H3 size from a prior session.
  return { v, loras: S.loras.map(l => ({ ...l })), layout: (S.layout || []).map(b => ({ ...b })), mpChosen: S.mpChosen, prevH3Mp: S.prevH3Mp ?? null };
}
function applySnap(s) {
  if (!s) return;
  for (const [k, x] of Object.entries(s.v || {})) {
    if (k.startsWith('radio:')) { const r = $(`input[name="${k.slice(6)}"][value="${x}"]`); if (r) r.checked = true; }
    else { const el = document.getElementById(k); if (!el) continue;
      if (el.tagName === 'SELECT' && ![...el.options].some(o => o.value === x)) continue;
      setVal(k, x); }
  }
  if (s.loras) S.loras = s.loras.map(l => ({ ...l }));
  S.layout = (s.layout || []).map(b => ({ ...b })); S.layoutSel = -1; renderLayout();
  if (s.mpChosen !== undefined) S.mpChosen = !!s.mpChosen;
  if ('prevH3Mp' in s) S.prevH3Mp = s.prevH3Mp ?? null;
  placeAllSegs();   // code-driven radio/segment changes produce no events
}
const persistForm = () => save('form.' + S.mode, snap());
const persistAssets = () => save('assets', { lists: S.lists, guides: S.guides });

function setMode(m) {
  showModels(false);
  persistForm();
  S.mode = m;
  save('mode', m);
  document.body.classList.remove('sb-open');
  $$('#tabs button').forEach(b => { const on = b.dataset.mode === m; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  S.sel.clear(); updateBulk();
  const d = DEFAULTS[group(m)];
  const prevProfile = S.lastProfile;
  S.loras = [];
  setVal('steps', d.steps); setVal('prefix', d.prefix);
  fillModeOptions();
  setVal('sampler', d.sampler); setVal('scheduler', d.scheduler);
  const saved = cleanSnap(load('form.' + m, null));
  applySnap(saved);
  // The saved video type decides which models are listed, so its model may only be on offer now.
  if (m === 'video' && S.modelsFor !== radio('vmode')) { fillModeOptions(); applySnap(saved); }
  // First visit to an edit tab with a compact model: keep the source picture's shape, not the last tab's ratio.
  if (!saved && ['i2i', 'multi'].includes(m)) setVal('aspect', 'source image');
  if (m !== 'video' && +val('steps') === d.steps && val('sampler') === d.sampler) {
    if (compactImage()) {
      if (!isCompactProfile(prevProfile)) { S.prevH3Mp = +val('mp'); S.mpChosen = false; }
      if (mossImage()) setMossDefaults(); else setFlux2Defaults();
    }
    else if (officialImage()) { setVal('steps', 6); setVal('sampler', 'euler'); setVal('scheduler', 'simple'); }
  } else if (m !== 'video' && compactImage() && (mossImage() ? isMossDefaultSampling : isFlux2DefaultSampling)(+val('steps'), val('sampler'))
             && !S.mpChosen && +val('mp') === 3) {
    // A saved session still carrying the H3 3 MP default: the compact models start at 1 MP.
    setVal('mp', 1);
  } else if (m !== 'video' && !saved && isCompactProfile(prevProfile) && !compactImage()) {
    setVal('mp', S.prevH3Mp ?? 3);
  }
  fillModeOptions();
  S.mossTask = mossTask();   // this tab's saved settings stand
  refresh();
  syncLastModel();
}

/* ───────── visibility, labels, derived values ───────── */
function refresh() {
  syncMossTask();
  // The profile selector is for image models only; video is H3-only.
  const profileEl = $('#profile');
  if (profileEl && profileEl.closest('label')) profileEl.closest('label').classList.toggle('hidden', S.mode === 'video');
  // Auto names the model it resolved to, so the prompt box always says what will run.
  if (profileEl) {
    const detected = PROFILE_LABELS[profileForName(val('model'))];
    profileEl.options[0].textContent = detected ? `Auto · ${detected}` : 'Auto';
  }
  // A restored form can select a model before its compatible loaders are populated,
  // or leave another family's encoder or VAE selected. Refill so fillModeOptions can
  // clear the stale family and pick this model's defaults.
  if (compactImage() && S.info.CLIPLoader && S.info.VAELoader) {
    const allTe = opts('CLIPLoader', 'clip_name'), allVae = opts('VAELoader', 'vae_name');
    const fitsTe = flux2Klein4B() ? n => /qwen_3_4b/i.test(n) : isMossTextEncoderName;
    const staleFamily = ![null, imageFamily()].includes(textEncoderFamily(val('te'))) || isH3VaeName(val('vae'));
    const outsideLists = explicitProfile()
      ? !allTe.includes(val('te')) || !allVae.includes(val('vae'))
      : !allTe.filter(fitsTe).includes(val('te')) || !allVae.filter(isFlux2VaeName).includes(val('vae'));
    if (staleFamily || outsideLists) fillModeOptions();
  }
  const m = S.mode, vm = radio('vmode');
  if (m === 'video' && S.info.UNETLoader && S.modelsFor !== vm) { fillModeOptions(); persistForm(); syncLastModel(); }
  const flux2Image = m !== 'video' && flux2Klein4B(), moss = mossImage();
  if (trimForeignLoras()) persistForm();
  // Picture labels and the slot limit depend on the model family.
  const slots = $('#slots-multi'), family = imageFamily();
  if (slots.dataset.family !== family) {
    slots.dataset.family = family;
    renderList('i2i'); renderList('multi');
  }
  const scheduler = $('#scheduler');
  if (scheduler) {
    scheduler.disabled = flux2Image;
    scheduler.title = flux2Image ? 'FLUX.2 Klein uses Flux2Scheduler.' : '';
  }
  $$('[data-show]').forEach(el => el.classList.toggle('hidden', !el.dataset.show.split(' ').includes(m)));
  $$('[data-vshow]').forEach(el => { if (m === 'video') el.classList.toggle('hidden', !el.dataset.vshow.split(' ').includes(vm)); });
  $$('[data-moss]').forEach(el => el.classList.toggle('hidden', !moss || !el.dataset.moss.split(' ').includes(m)));
  $$('[data-custom]').forEach(el => el.classList.toggle('hidden', val('aspect') !== 'custom pixels'));
  $('#promptLabel').textContent = m === 't2i' || m === 'video' ? 'Prompt' : 'Instruction';
  $('#promptHint').textContent = {
    t2i: moss ? 'Describe the finished picture in detail. Put words that should appear in "quotes".'
      : 'Used as-is: no hidden preservation wording.',
    i2i: moss ? 'e.g. "Change only the mug to a glass of water. Keep the table, light and framing unchanged."'
      : flux2Image ? 'Say what changes and what it becomes, e.g. "Replace the mug with a glass of water."'
      : 'Describe the change; say what must stay. "<Picture 1>." is prepended automatically if missing.',
    multi: compactImage() ? `Give each picture a role, e.g. "Put the mug from image 2 on the table in image 1." Up to ${COMPACT_MAX_PICTURES} pictures.`
      : 'Assign each picture a role, e.g. "Keep the room from <Picture 1>, use the light of <Picture 2>."',
    video: { t2v: 'Describe picture and sound. Timelines like "[0s-2s] …" work; H3 also generates audio.',
             first: 'The first frame is fixed; describe the motion, camera and sound that follow.',
             firstlast: staleEnd() || 'Describe how the shot gets from the first frame to the last.',
             ref: 'Refer to references by tag: <Picture N>, <Video N>, <Audio N>.' }[vm],
  }[m];
  $('#prompt').placeholder = m === 't2i' ? 'Describe the image…' : m === 'video' ? 'Describe the shot, motion and sound…' : 'Describe the edit…';
  renderTags();
  updateCanvas();
  updateDuration();
  renderPresets();
  $('#promptCount').textContent = val('prompt').length ? `${val('prompt').length} chars` : '';
  autosize($('#prompt'));
  renderBuilder();
  syncMossPanels();
  syncBandSummaries();
  placeAllSegs();
}

/* The composer's prompt field grows with its text up to a cap, like Messages. */
function autosize(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight + 2, 220) + 'px';
}

/* A first and last frame prompt states when the last frame lands, so changing the length makes it wrong. */
function staleEnd() {
  const said = [...val('prompt').matchAll(/aligns with the (\d+\.\d\d)-second mark/g)].pop()?.[1], now = vidSeconds().toFixed(2);
  return said && said !== now ? `The prompt puts the last frame at ${said} s, but the video is now ${now} s long. Use the Prompt Builder again, or change the number.` : '';
}
function tagsForMode() {
  const m = S.mode;
  if (m === 'i2i') return [pictureRef(1)];
  if (m === 'multi') return S.lists.multi.map((_, i) => pictureRef(i + 1));
  if (m === 'video' && radio('vmode') === 'ref') {
    const t = S.lists.refImg.map((_, i) => `<Picture ${i + 1}>`);
    let a = 0;
    S.lists.refVid.forEach((_, i) => { if (val('refVidAudio')) t.push(`<Audio ${++a}>`); t.push(`<Video ${i + 1}>`); });
    S.lists.refAud.forEach(() => t.push(`<Audio ${++a}>`));
    return t;
  }
  return [];
}
function renderTags() {
  $('#tagChips').innerHTML = tagsForMode().map(t => `<button type="button" data-tag="${esc(t)}">${esc(t)}</button>`).join('');
}
function insertAtCursor(text) {
  const ta = $('#prompt'), s = ta.selectionStart, e = ta.selectionEnd;
  const pad = s > 0 && !/\s$/.test(ta.value.slice(0, s)) ? ' ' : '';
  ta.value = ta.value.slice(0, s) + pad + text + ' ' + ta.value.slice(e);
  ta.selectionStart = ta.selectionEnd = s + pad.length + text.length + 1;
  ta.focus(); persistForm(); refresh();
}

/* ───────── prompt builder ─────────
   One set of steps and one draft per mode, with a writer per model family (writeH3Prompt,
   writeFlux2Prompt, writeMossPrompt), and one for video (writeVideoPrompt). Elements marked data-family in the sheet show for those families only.
   The H3 writer assembles the fields above into one detailed English paragraph following the official
   h3-image-prompt-writing guides (docs/prompt-guide-*.md): T2I writes purpose → subject →
   layout → quoted lettering → light/material → exclusions; editing follows the reference protocol
   <Picture N> definitions → "The target image …" → per-subject relationships → changed details. */
const BLD_TYPES = [
  ['photo', 'Photo', 'A naturalistic photograph of '], ['cinematic', 'Cinematic', 'A cinematic still of '],
  ['illustration', 'Illustration', 'An illustration of '], ['painting', 'Painting', 'A painting of '],
  ['poster', 'Poster', 'A poster design: '], ['infographic', 'Infographic', 'An infographic: '],
  ['ui', 'UI screen', 'A UI screen showing '], ['product', 'Product shot', 'A product shot of '],
  ['logo', 'Logo / mark', 'A logo mark: '], ['grid', 'Grid / storyboard', 'A grid of panels: '], ['free', 'Free text', ''],
];
const BLD_RATIOS = ['1:1', '5:4', '4:3', '3:2', '16:9', '21:9', '4:5', '3:4', '2:3', '9:16'];
// plain labels for the four reference relationships; the assembled prompt still uses the guide's wording
const BLD_RELS = { full: 'Keep as is', partial: 'Keep, but change', transfer: 'Borrow a property', weak: 'Loose inspiration' };
const BLD_REL_HINT = {
  full: '', partial: 'its shape, position and scale remain while its colour changes',
  transfer: 'body colour transferred to <Subject 1>', weak: 'style reference for the new background, with freely adapted forms',
};
const FLUX2_REL_HINT = {
  full: '', partial: 'from red to deep cobalt blue',
  transfer: 'green glaze, applied to the mug in image 1', weak: 'the style of the new background',
};
const BLD_REL_TIP = {
  full: 'It appears in the result exactly as it is.',
  partial: 'Some of it stays and some changes. Say which below. For a person, keep the face and change the rest.',
  transfer: 'The result takes one exact property from it, such as its colour or material.',
  weak: 'The result only takes inspiration from it, such as a style or mood.',
};
const FLUX2_DET_LABEL = { partial: 'What changes, and what it becomes', transfer: 'Which property, and where it goes', weak: 'What it inspires' };
const BLD_DET_LABEL = { partial: 'What stays and what changes', transfer: 'Which property, and where it goes', weak: 'What it inspires' };
/* one-click phrases for the free-text steps; clicking again removes the phrase */
const BLD_SUGG = {
  'b-layout': { sep: ', ', list: ['a close-up view', 'a medium shot', 'a wide shot', 'seen from a low angle', 'seen from above',
    'the subject centred in the frame', 'the subject on the left third', 'a softly blurred background'] },
  'b-light': { sep: ', ', list: ['soft window light', 'golden-hour sunlight', 'overcast daylight', 'studio lighting on a plain backdrop',
    'neon light at night', 'warm earth tones', 'muted pastel colours', 'high-contrast black and white', 'fine film grain',
    'glossy surfaces with crisp reflections'] },
  'b-exclude': { sep: ', ', list: ['watermarks', 'brand logos', 'additional people', 'borders or frames'] },
  // physical wording: "lighting matches the scene" gives the model nothing to act on
  'b-changes': { sep: '; ', list: ['the camera angle and framing remain the same',
    'the light keeps the direction and colour of the original scene', 'new shadows fall the same way as the existing ones',
    'the same grain, noise and sharpness as the original photo', 'everything outside the edited area stays as it is'] },
  'b-vstyle': { sep: ', ', list: ['live-action, cinematic', 'handheld documentary', '2D-animated', '3D CG', 'claymation', 'watercolour', 'vintage film',
    'soft natural light', 'neon light at night', 'muted colours'] },
  'b-vsound': { sep: ', ', list: ['quiet room tone', 'light wind', 'steady rain', 'distant traffic', 'birdsong', 'footsteps', 'the rustle of clothing', 'a low crowd murmur'] },
  // instruments, speed and volume: MiniMax says mood words give the model nothing to play
  'b-vmusic': { sep: ', ', list: ['slow solo piano', 'soft acoustic guitar at a moderate tempo', 'sustained low strings', 'an electronic pulse at a fast tempo',
    'a light drum rhythm', 'getting louder towards the end', 'fading out at the end'] },
};
const escRe = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const snipRe = snip => new RegExp(`(?:^|\\s*[,;]\\s*)${escRe(snip)}(?=\\s*(?:[,;.]|$))`, 'i');
const hasSnip = (text, snip) => snipRe(snip).test(text.trim());
function toggleSnip(text, snip, sep) {
  const t = text.trim();
  if (hasSnip(t, snip)) return t.replace(snipRe(snip), '').replace(/^[\s,;.]+/, '').trim();
  return t ? t.replace(/[,;.\s]*$/, '') + sep + snip : snip;
}
const BLD_QUICK = [   // appended to a partial-preservation detail; edits to lock a person's identity
  'face, facial features, hairstyle and skin tone remain exactly as in the source',
  'body proportions and apparent age remain',
  'clothing changes', 'pose, gaze and expression change', 'the background remains unchanged',
];
const FLUX2_QUICK = ['keep the same shape, position and scale', 'keep the material and texture',
  'keep the face, hairstyle and skin tone exactly the same', 'keep the pose and expression'];
/* "Something new" cards: an object that is in none of the pictures. Placement, size against
   something already in the frame, and how it takes the scene's light are what make an
   insertion look photographed rather than pasted on. */
const BLD_ADD_FIELDS = [
  ['what', 'What it is', 'a small orange tabby cat'],
  ['where', 'Where it goes and what it touches', 'sitting on the left end of <Subject 1>, tail curled around its paws'],
  ['size', 'Size, compared with something in the picture', 'about as tall as the bench backrest'],
  ['blend', 'How it takes the scene’s light', 'pick a few below, or write your own'],
];
const BLD_ADD_BLEND = ['lit by the light sources already in the scene, from the same direction',
  'soft contact shadows where it touches surfaces', 'colours muted to match the scene',
  'the same grain, noise and sharpness as the rest of the photo'];
const bldAddBlank = () => ({ what: '', where: '', size: '', blend: '' });
const BLD_TEXT_FIELDS = { 'b-subject': 'subject', 'b-layout': 'layout', 'b-light': 'light', 'b-exclude': 'exclude', 'b-target': 'target', 'b-instruction': 'instruction', 'b-changes': 'changes',
  'b-vstyle': 'style', 'b-vsummary': 'summary', 'b-vsound': 'sound', 'b-vmusic': 'music' };
const BLD_EXAMPLES = {
  t2i: [
    { label: 'Potter · photograph', type: 'photo', ratio: '', noText: true, texts: [], exclude: 'lettering or additional people',
      subject: 'a woman potter seated at a pottery wheel in a sunlit workshop, viewed from her left side at approximately hand level; she leans slightly forward with relaxed shoulders and looks down at the clay, her left hand supporting the bowl’s outer wall while the fingertips of her right hand shape the inner surface near the rim',
      layout: 'a medium composition includes her profile, shoulders, forearms, hands and the complete bowl on the wheel, with enough of the wheel and stool visible to make her working posture clear; a worn wooden workbench and quiet shelves recede out of focus, keeping attention on the hands',
      light: 'soft sunlight enters from a side window, catching the moisture on the clay and casting gentle shadows beneath her wrists; wet slip coats her fingertips and gathers in fine concentric ridges on the rounded bowl; warm earth tones, believable skin texture and subtle workshop wear give the scene a tactile, unposed quality' },
    { label: 'Sales dashboard · infographic', type: 'infographic', ratio: '16:9', noText: false, texts: [], exclude: 'invented dates, forecasts, percentage changes or additional data series',
      subject: 'a clean sales dashboard on a warm white background in a restrained charcoal-and-teal palette with crisp sans-serif typography and a consistent alignment grid, titled “Quarterly sales”, summarizing products A, B and C with 12, 18 and 9 units',
      layout: 'the title “Quarterly sales” sits at the upper left; two compact summary cards occupy the top row beneath it — “Total units” with the value “39” and “Best-performing product” with “B — 18 units”; the lower left contains a large vertical bar chart whose horizontal axis is labeled “Product” with categories “A”, “B” and “C” in that order and whose vertical axis is labeled “Units” with evenly spaced ticks at 0, 5, 10, 15 and 20, all bars sharing one zero baseline and equal widths, heights corresponding exactly to 12, 18 and 9 with each value printed above its bar, product B teal while A and C share a muted gray, thin horizontal gridlines aiding the scale; the lower right holds a compact table with column headings “Product” and “Units” and rows “A | 12”, “B | 18” and “C | 9”, its B row carrying a subtle teal accent matching the highlighted bar; balanced spacing separates cards, chart and table',
      light: '' },
  ],
  edit: [
    { label: 'Blue cup · local colour edit', target: 'shows <Subject 1> with a blue finish',
      subs: [{ what: 'red cup on the left', rel: 'partial', detail: 'its shape, material, position and scale remain while its surface colour changes' },
             { what: 'lemon on the right', rel: 'full', detail: '' }],
      changes: 'the blue finish follows the existing surface shading and highlights of <Subject 1>, with the rest of the source image unchanged', texts: [] },
    { label: 'Fashion poster · property transfer', target: 'is a portrait fashion poster featuring <Subject 1> beneath a short headline',
      subs: [{ what: 'front-facing beige coat', rel: 'partial', detail: 'its cut, fabric texture, folds and front-facing presentation remain while its colour, scale and placement change' },
             { what: 'body colour of the vase', rel: 'transfer', detail: 'body colour transferred to <Subject 1>' }],
      changes: '<Subject 1> is centred in the lower two-thirds of the poster with its full hem and sleeves visible; a new warm off-white background extends evenly to the edges, leaving generous space around the garment',
      texts: [{ text: 'A quieter kind\nof bold.', where: 'above the coat in large charcoal serif lettering, on two centered lines' }] },
    { label: 'Cat on a bench · adding something new', target: 'shows the same park scene with a small cat sitting on <Subject 1>',
      subs: [{ what: 'wooden park bench in the middle', rel: 'full', detail: '' }],
      adds: [{ what: 'a small orange tabby cat', where: 'sitting upright on the left end of <Subject 1>, tail curled around its paws, looking toward the path',
        size: 'about as tall as the bench backrest, roughly one fifth of the bench’s length',
        blend: 'lit by the same overcast daylight from above, a soft contact shadow beneath it on the seat slats, the same grain and sharpness as the rest of the photo' }],
      changes: 'the path, trees, light and framing of <Picture 1> stay as they are', texts: [] },
    { label: 'Café portrait · identity locked', target: 'shows the same woman seated at the café table, turning her head slightly toward the window with a calm, faint smile',
      subs: [{ what: 'woman in the denim jacket at the centre', rel: 'partial',
        detail: 'her face, facial features, hairstyle, skin tone and apparent age remain exactly as in <Picture 1>, while her clothing, pose and expression change' }],
      changes: 'she now wears a rust-coloured chunky knit sweater with visible stitching and sleeves pushed to the wrists, hands loosely wrapped around a white ceramic cup; her shoulders angle three-quarters toward the window with her weight settled into the chair and forearms resting on the table; the corners of her lips lift slightly and her eyes soften toward the light; the blurred café interior and warm side lighting of <Picture 1> continue unchanged',
      texts: [] },
  ],
};
/* FLUX.2 examples. `pictures` is how many the edit needs; Image to Image only offers the single-picture ones. */
const FLUX2_EXAMPLES = {
  t2i: [
    { label: 'Florist · photograph', type: 'photo', ratio: '3:2', texts: [],
      subject: 'a florist in a dark green apron ties a bouquet of white tulips with brown string at a wooden counter, looking down at the knot',
      layout: 'a medium shot from the front, with the hands and the bouquet in sharp focus and buckets of flowers softly blurred behind',
      light: 'soft morning light enters from a large window on the left, glowing through the petals and leaving gentle shadows across the counter' },
    { label: 'Open day · poster', type: 'poster', ratio: '2:3',
      subject: 'a bold flat-colour design for a school open day, with a large orange paper crane above a pale blue background',
      layout: 'the crane fills the upper two thirds, with generous empty space around it',
      texts: [{ text: 'OPEN DAY', where: 'across the bottom in large dark blue sans-serif capitals' }],
      light: 'even, shadow-free light with crisp paper edges' },
  ],
  edit: [
    { label: 'Mug · colour change', pictures: 1, subs: [{ what: 'mug', rel: 'partial', detail: 'from red to deep cobalt blue' }],
      changes: 'everything outside the edited area stays as it is' },
    { label: 'Street · change of season', pictures: 1, instruction: 'Change the season to winter, with fresh snow on the roofs and pavement and pale overcast light',
      changes: 'the buildings, the camera angle and the framing remain the same' },
    { label: 'Cat on a bench · adding something new', pictures: 1, subs: [{ what: 'wooden bench', rel: 'full', detail: '' }],
      adds: [{ what: 'a small orange tabby cat', where: 'sitting on the left end of the bench, tail curled around its paws', size: 'about as tall as the bench backrest',
        blend: 'lit by the light sources already in the scene, from the same direction, soft contact shadows where it touches surfaces' }] },
    { label: 'Lamp into a room · two pictures', pictures: 2, instruction: 'Place the lamp from image 2 on the right side of the table in image 1, next to the books',
      subs: [{ what: 'mug, books and wall', rel: 'full', detail: '' }, { what: '', rel: 'full', detail: '' }] },
    { label: 'Photo in another style · two pictures', pictures: 2, instruction: 'Change image 1 to match the style of image 2',
      changes: 'the people, objects and framing of image 1 stay where they are' },
  ],
};
const MOSS_EXAMPLES = [
  { label: 'Library hours · notice', type: 'poster', ratio: '2:3',
    subject: 'a printed library notice on warm white paper, with a dark green band across the top and a small line drawing of an open book beneath the title',
    layout: 'everything is centred with wide margins, and the opening hours sit in two aligned columns below the title',
    texts: [{ text: 'LIBRARY HOURS', where: 'at the top in large dark green capitals' },
      { text: 'Monday to Friday 8.30 am to 10 pm\nSaturday 9 am to 5 pm\nSunday closed', where: 'in the middle in plain black sans-serif' },
      { text: 'Bring your student card', where: 'at the bottom in small dark green italics' }],
    light: 'flat, even light with a fine paper texture', exclude: 'icons or additional lettering' },
];
/* Edits are written as instructions for both compact models. New images are for FLUX.2 only:
   MOSS-Image wants a description of the finished picture, like H3. */
const bldInstructs = () => flux2Klein4B() || (mossImage() && bldVariant() === 'edit');
const bldExamples = () => {
  const kind = bldVariant();
  if (bldVideo()) return VID_EXAMPLES[radio('vmode')] || [];
  if (mossImage() && kind === 't2i') return [...MOSS_EXAMPLES, ...BLD_EXAMPLES.t2i];
  if (!bldInstructs()) return BLD_EXAMPLES[kind] || [];
  return (FLUX2_EXAMPLES[kind] || []).filter(x => S.mode !== 'i2i' || x.pictures === 1);
};
const bldBlank = kind => kind === 't2i'
  ? { type: 'photo', subject: '', layout: '', light: '', exclude: '', noText: false, texts: [], ratio: '' }
  : kind === 'edit' ? { subs: [], adds: [], target: '', instruction: '', changes: '', texts: [] } : vidDraft();
const bldVideo = () => S.mode === 'video';
const bldVariant = () => S.mode === 't2i' ? 't2i' : IMG_MODES.includes(S.mode) ? 'edit' : radio('vmode') === 'ref' ? 'ref' : 'video';
const bldKey = () => bldVariant() === 'ref' ? 'ref' : S.mode;
const bldState = () => S.bld[bldKey()] || (S.bld[bldKey()] = bldBlank(bldVariant()));
const saveBld = () => save('builder', S.bld);
const bq = s => `"${String(s).trim()}"`;
const bLower = s => /^A[n]? |^The /.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
const bDot = s => /[.!?]$/.test(s.trim()) ? s.trim() : s.trim() + '.';
const bSent = s => { s = bDot(s); return s.charAt(0).toUpperCase() + s.slice(1); };

function bldTextSentences(list, asEdit = false) {
  const out = [];
  for (const t of list || []) {
    const lines = String(t.text || '').split('\n').map(s => s.trim()).filter(Boolean);
    if (!lines.length) continue;
    const where = String(t.where || '').trim() || 'in the image';
    out.push(lines.length === 1 ? (asEdit ? `Add the text ${bq(lines[0])} ${bDot(where)}` : `The text ${bq(lines[0])} appears ${where}.`)
      : `${asEdit ? 'Add text' : 'The text appears'} ${where}, arranged on ${lines.length} lines: ${lines.map(bq).join(', then ')}.`);
  }
  return out;
}
/* later mentions of "a cat" read "the cat"; a name or "the …" is repeated as written */
const bAddRef = w => /^(a|an)\s+/i.test(w) ? 'the ' + w.replace(/^(a|an)\s+/i, '') : w;
function bldAddSentences(adds, asEdit = false) {
  const out = [];
  for (const a of adds || []) {
    const w = String(a.what || '').trim().replace(/[.,;]+$/, '');
    if (!w) continue;
    const where = String(a.where || '').trim().replace(/[.,;]+$/, ''), size = String(a.size || '').trim().replace(/[.,;]+$/, '');
    const ref = bAddRef(w), blend = String(a.blend || '').trim();
    if (asEdit) out.push(bDot(`Add ${w}${where ? `, ${where}` : ' to the scene'}`));
    else out.push(bSent(where ? `${w} is added, ${where}` : `${w} is added to the scene`));
    if (size) out.push(bSent(`${ref} appears at true scale for the scene, ${size}`));
    if (blend) out.push(bSent(`${ref} takes the scene’s own light: ${blend}`));
  }
  return out;
}
/* "keep everything else" next to a change that touches the whole picture (weather, time of day,
   season, style): the model can't do both, and usually does half of each. */
const BLD_KEEP_ALL = /\b(?:rest of the (?:source |original )?(?:image|picture|photo|scene)|everything (?:else|outside the edited area))\b[^.;]*?\b(?:unchanged|remains?|stays?|preserved|as it is|the same)\b/i;
const BLD_GLOBAL = [
  [/\b(?:rain(?:s|ing|y)?|snow(?:s|ing|y)?|fog(?:gy)?|mist(?:y)?|storm(?:y)?|thunderstorm)\b/i, 'a weather change'],
  [/\b(?:at night|night[- ]?time|sunset|sunrise|dusk|dawn|golden[- ]hour|time of day)\b/i, 'a time-of-day change'],
  [/\b(?:in (?:autumn|winter|spring|summer)|autumn|wintry|snow-covered)\b/i, 'a change of season'],
  [/\b(?:as an? (?:painting|watercolou?r|sketch|cartoon|illustration|anime)|in the style of|restyled|colour grade|color grade)\b/i, 'a change of style'],
];
function bldConflict(b) {
  const main = bldInstructs() ? b.instruction : b.target;
  const keep = [b.changes, main].map(x => String(x || '')).join(' ');
  if (!BLD_KEEP_ALL.test(keep)) return null;
  const said = [main, b.changes, ...(b.adds || []).flatMap(a => [a.where, a.blend])]
    .map(x => String(x || '')).join(' ').replace(/\b(?:no|without|not)\s+\w+/gi, ' ');
  for (const [re, kind] of BLD_GLOBAL) {
    const m = said.match(re);
    if (m) return { word: m[0].toLowerCase(), kind };
  }
  return null;
}
/* H3: finished-state paragraphs in the order of the vendored guides. */
function writeH3Prompt(b) {
  const parts = [];
  if (bldVariant() === 't2i') {
    const t = BLD_TYPES.find(x => x[0] === b.type) || BLD_TYPES[0], subj = (b.subject || '').trim();
    if (subj) parts.push(bSent(b.type === 'free' ? subj : t[2] + bLower(subj)));
    if ((b.layout || '').trim()) parts.push(bSent(b.layout));
    parts.push(...bldTextSentences(b.texts));
    if (b.noText) parts.push('No lettering or text appears.');
    if ((b.light || '').trim()) parts.push(bSent(b.light));
    const ex = (b.exclude || '').trim().replace(/^no\s+/i, '');
    if (ex) parts.push(`No ${ex} appear.`);
  } else {
    const pics = S.lists[S.mode] || [];
    const subs = (b.subs || []).map((s, i) => ({ ...s, i }))
      .filter(s => (s.what || '').trim() && (!pics.length || s.i < pics.length));
    subs.forEach(s => {
      const w = (s.what || '').trim();
      parts.push(/<Picture/i.test(w) ? bDot(`${w.charAt(0).toUpperCase() + w.slice(1)} is <Subject ${s.i + 1}>`)   // free text citing pictures itself
        : `The ${w.replace(/^(the|a|an)\s+/i, '')} in <Picture ${s.i + 1}> is <Subject ${s.i + 1}>.`);
    });
    const tg = (b.target || '').trim();
    if (tg) parts.push(bSent(/^the target image\b/i.test(tg) ? tg : 'The target image ' + bLower(tg)));
    subs.forEach(s => {
      const d = (s.detail || '').trim(), n = `<Subject ${s.i + 1}>`;
      if (s.rel === 'full') parts.push(`${n} is fully preserved.`);
      else if (s.rel === 'partial') parts.push(`${n} is partially preserved; ${bDot(d || 'the requested changes are applied')}`);
      else if (s.rel === 'transfer') parts.push(`${n} supplies the exact ${bDot(d || 'property the target asks for')}`);
      else parts.push(`${n} serves as a weak ${bDot(d || 'reference for the target, with freely adapted forms')}`);
    });
    parts.push(...bldAddSentences(b.adds));
    if ((b.changes || '').trim()) parts.push(bSent(b.changes));
    parts.push(...bldTextSentences(b.texts));
  }
  return parts.join(' ');
}

/* FLUX.2 Klein: subject first, light last, style as a closing tag; edits are instructions.
   See docs/prompt-notes-flux2.md. Drafts are shared with H3, so fields may hold H3 tags. */
const FLUX2_STYLE = { photo: 'naturalistic photograph', cinematic: 'cinematic film still', illustration: 'illustration',
  painting: 'painting', product: 'professional product photograph' };
function writeFlux2Prompt(b) {
  const parts = [], trim = x => String(x || '').trim(), bare = x => trim(x).replace(/[.,;]+$/, '');
  if (bldVariant() === 't2i') {
    const t = BLD_TYPES.find(x => x[0] === b.type) || BLD_TYPES[0], subj = trim(b.subject), style = FLUX2_STYLE[b.type];
    if (subj) parts.push(bSent(style || b.type === 'free' ? subj : t[2] + bLower(subj)));
    if (trim(b.layout)) parts.push(bSent(b.layout));
    parts.push(...bldTextSentences(b.texts));
    if (trim(b.light)) parts.push(bSent(b.light));
    if (style && parts.length) parts.push(`Style: ${style}.`);
    return parts.join(' ');
  }
  const pics = S.lists[S.mode] || [], subs = b.subs || [];
  // "the red cup in image 1", or the words as typed when they already name a picture
  const noun = i => {
    const w = plain(bare(subs[i]?.what), false).replace(/^(the|a|an)\s+/i, '');
    return !w ? `image ${i + 1}` : /\bimage \d/i.test(w) ? `the ${w}` : `the ${w} in image ${i + 1}`;
  };
  function plain(text, subjects = true) {
    return String(text || '').replace(/<Picture (\d+)>/gi, 'image $1')
      .replace(/<Subject (\d+)>/gi, (_, n) => subjects ? noun(n - 1) : `image ${n}`);
  }
  const named = subs.map((s, i) => ({ ...s, i })).filter(s => trim(s.what) && (!pics.length || s.i < pics.length));
  if (trim(b.instruction)) parts.push(bSent(plain(b.instruction)));
  for (const s of named) {
    const d = bare(plain(s.detail));
    if (s.rel === 'partial' && d) parts.push(bSent(`Change ${noun(s.i)}${/^(from|to|into|so|by)\b/i.test(d) ? ' ' : ': '}${d}`));
    if (s.rel === 'transfer') parts.push(bSent(`From ${noun(s.i)}, take ${d ? `the exact ${d.replace(/^(the|its|a|an)\s+/i, '')}` : 'only the property the edit asks for'}`));
    if (s.rel === 'weak') parts.push(bSent(`Use ${noun(s.i)} as loose inspiration for ${d.replace(/^for\s+/i, '') || 'the overall style and mood'}`));
  }
  parts.push(...bldAddSentences((b.adds || []).map(a => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, plain(v)]))), true));
  parts.push(...bldTextSentences((b.texts || []).map(t => ({ ...t, where: plain(t.where) })), true));
  if (trim(b.changes)) parts.push(bSent(plain(b.changes)));
  for (const s of named) if (s.rel === 'full') parts.push(`Keep ${noun(s.i)} exactly the same.`);
  return parts.join(' ');
}
/* MOSS-Image: a caption of the finished picture for new images. What to leave out goes into the
   negative prompt instead (mossNegative). Edits follow the wording its edit adapter was trained on. */
function writeMossPrompt(b) {
  if (bldVariant() === 't2i') return writeH3Prompt({ ...b, noText: false, exclude: '' });
  const text = writeFlux2Prompt(b), changes = (text.match(/\bChange the /g) || []).length;
  let out = changes === 1 ? text.replace(/\bChange the /, 'Change only the ') : text;
  if (S.mode === 'i2i') out = out.replace(/ in image 1\b/g, '');   // the only picture needs no number
  return changes === 1 && !/\b(?:keep|unchanged|remain|stays?)\b/i.test(out) ? `${out} Keep everything else unchanged.` : out;
}
function mossNegative(b) {
  const out = String(b.exclude || '').trim().replace(/^no\s+/i, '').replace(/\s+or\s+/gi, ', ').replace(/[.\s]+$/, '');
  return [MOSS_NEGATIVE, b.noText && 'text, lettering', out].filter(Boolean).join(', ');
}
/* ── video prompts ──
   H3 video wants labelled parts, and an opening line that says where first and last frames fall. ComfyUI adds
   none of it. See docs/prompt-notes-video.md. Text to Video and the two frame types share a draft ('video').
   References has its own ('ref'), because its text uses <Subject N> tags the others do not have. */
const VID_FRAMING = [['', 'Not set'], ['an extreme close-up', 'Extreme close-up'], ['a close-up', 'Close-up: a face or one object'],
  ['a medium shot', 'Medium: waist up'], ['a medium-wide shot', 'Medium-wide: knees up'], ['a wide shot', 'Wide: whole body and place'],
  ['an extreme wide shot', 'Very wide: mostly the place'], ['an over-the-shoulder shot', 'Over someone’s shoulder'],
  ['a low-angle shot', 'From below'], ['a high-angle shot', 'From above'], ['an aerial shot', 'From the air']];
const VID_SEEN = { join: ', revealing ', ask: 'What comes into view' };
const VID_CAMERA = {
  static: { label: 'Stays still', verb: 'holds a static shot', join: ' of ', ask: 'Of what', fixed: true },
  push: { label: 'Moves closer (push in)', verb: 'pushes in', join: ' toward ', ask: 'Toward what' },
  pull: { label: 'Moves back (pull out)', verb: 'pulls out', ...VID_SEEN },
  track: { label: 'Follows (tracking shot)', verb: 'moves in a tracking shot', join: ', following ', to: 'the subject', ask: 'Following what' },
  arc: { label: 'Circles around (arc)', verb: 'moves in an arc', join: ' around ', to: 'the subject', ask: 'Around what' },
  panl: { label: 'Turns left (pan)', verb: 'pans left', ...VID_SEEN }, panr: { label: 'Turns right (pan)', verb: 'pans right', ...VID_SEEN },
  tiltu: { label: 'Tilts up', verb: 'tilts up', ...VID_SEEN }, tiltd: { label: 'Tilts down', verb: 'tilts down', ...VID_SEEN },
  truckl: { label: 'Slides left (truck)', verb: 'trucks left', ...VID_SEEN }, truckr: { label: 'Slides right (truck)', verb: 'trucks right', ...VID_SEEN },
  pedu: { label: 'Rises (pedestal up)', verb: 'pedestals up', ...VID_SEEN }, pedd: { label: 'Sinks (pedestal down)', verb: 'pedestals down', ...VID_SEEN },
  zoomi: { label: 'Zooms in', verb: 'zooms in', join: ' on ', ask: 'On what' }, zoomo: { label: 'Zooms out', verb: 'zooms out', ...VID_SEEN },
  rollc: { label: 'Rolls clockwise', verb: 'rolls clockwise', ...VID_SEEN }, rolla: { label: 'Rolls counterclockwise', verb: 'rolls counterclockwise', ...VID_SEEN },
  pov: { label: 'Someone’s own view (POV)', verb: 'holds a POV shot', join: ' from the eyes of ', to: 'the main subject', ask: 'Whose view', fixed: true },
  shake: { label: 'Shakes slightly', verb: 'shakes slightly', fixed: true }, shakes: { label: 'Shakes strongly', verb: 'shakes strongly', fixed: true },
};
const VID_SAY = [['says', 'Says'], ['asks', 'Asks'], ['whispers', 'Whispers'], ['shouts', 'Shouts'], ['sings', 'Sings'], ['voiceover', 'Voice-over, lips closed']];
// The languages MiniMax lists as stable. Others can be typed.
const VID_LANGS = ['English', 'Chinese', 'Japanese', 'Korean', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Russian', 'Arabic'];
const REF_ROLES = {
  img: [['subject', 'Someone or something to show'], ['view', 'Another view of a subject'], ['style', 'A style to follow'],
    ['first', 'The first frame'], ['last', 'The last frame']],
  vid: [['subject', 'Someone, something or a movement in it'], ['edit', 'The clip to edit'], ['continue', 'The clip to continue'],
    ['camera', 'Its camera moves and pacing']],
  aud: [['voice', 'Someone’s voice'], ['music', 'The background music'], ['track', 'The whole soundtrack'],
    ['tune', 'A style of music to follow'], ['none', 'Leave it out of the prompt']],
};
const REF_KEPT = { full: 'fully_preserved', partial: 'partially_preserved', transfer: 'attribute_transfer', weak: 'weak_reference' };
const REF_TASKS = [['video editing', ['edit']], ['video continuation', ['continue']], ['keyframe completion', ['first', 'last']],
  ['reference generation', ['subject', 'view', 'style', 'camera']], ['audio reuse', ['track', 'music']], ['audio reference', ['voice', 'tune']]];
const VID_EXAMPLES = {
  t2v: [
    { label: 'Potter · one shot', style: 'live-action, cinematic', sound: 'the low hum of the wheel, wet hands sliding over clay, quiet birdsong outside the window',
      shots: [{ frame: 'a medium-wide shot', cam: 'push', size: 'small', speed: 'slow', to: 'the hands',
        what: 'a potter in a clay-stained apron presses both thumbs into a spinning lump of clay, and its walls rise into a bowl between the hands. Morning light falls from a window on the left and shines on the wet clay' }] },
    { label: 'Bus stop · two shots, with speech', style: 'live-action, cinematic, neon light at night', sound: 'steady rain on the shelter roof, a car passing on the wet road',
      music: 'slow solo piano with long pauses',
      shots: [{ frame: 'a wide shot', cam: 'static', what: 'two students in raincoats wait under a bus shelter while rain runs off the roof and the wet road reflects a green sign' },
        { at: 2.5, frame: 'a close-up', what: 'the student with round glasses looks up from a phone and smiles',
          lines: [{ who: 'the student with round glasses and a soft, amused voice', say: 'says', words: 'We could just walk, you know.' }] }] },
    { label: 'Paper town · animation', style: '2D-animated, layered cut paper, muted colours', sound: 'paper rustling, a small bicycle bell, light wind',
      music: 'soft acoustic guitar at a moderate tempo',
      shots: [{ frame: 'a close-up', cam: 'pull', size: 'large', speed: 'slow', to: 'a whole street of paper houses',
        what: 'a paper cyclist wobbles over a folded bridge, and paper leaves flip over in the wind behind the wheels' }] },
  ],
  first: [
    { label: 'A photo comes to life', sound: 'quiet room tone, the rustle of clothing',
      shots: [{ cam: 'push', size: 'small', speed: 'slow', what: 'the person in <Picture 1> breathes in, blinks and slowly turns towards the light, and a few strands of hair move in the air' }] },
    { label: 'Someone speaks to the camera', sound: 'quiet room tone',
      shots: [{ cam: 'static', what: 'the person in <Picture 1> looks into the camera, smiles and lifts one hand to greet the viewer',
        lines: [{ who: 'the person in <Picture 1> with a calm, clear voice', say: 'says', words: 'Hello, and welcome to the studio.' }] }] },
  ],
  firstlast: [
    { label: 'One smooth movement', sound: 'quiet room tone, footsteps',
      shots: [{ what: 'the subject moves from the first position to the last in one continuous motion, first shifting its weight, then turning, then slowing down' }] },
    { label: 'Day turns into night', sound: 'distant traffic that thins out, then crickets',
      shots: [{ cam: 'static', what: 'the place stays the same while daylight fades, shadows grow longer, lamps switch on one after another and the sky turns dark blue' }] },
  ],
  ref: [
    { label: 'Someone in a place · two pictures', style: 'live-action, cinematic', sound: 'quiet café room tone, a page turning, cups clinking in the background',
      summary: 'shows <Subject 1> reading alone in <Subject 2>',
      next: { img: [{ what: 'a young woman with long dark hair and a blue cardigan' }, { what: 'a small café with a brick wall and a green sofa' }] },
      shots: [{ frame: 'a medium-wide shot', cam: 'push', size: 'small', speed: 'slow', to: '<Subject 1>',
        what: '<Subject 1> sits on the sofa in <Subject 2> with a book in her lap, turns a page and looks up towards the window' }] },
    { label: 'Change one thing · one clip', summary: 'the red jacket is now dark green',
      next: { vid: [{ role: 'edit', detail: 'the people, their movements, the background and the camera movement' }] },
      shots: [{ what: 'the jacket is dark green from the first frame to the last, with the same folds and shading as before' }] },
    { label: 'A voice from a recording · picture and audio', style: 'live-action, cinematic', sound: 'a crackling fireplace', summary: 'shows <Subject 1> inviting a guest in',
      next: { img: [{ what: 'an elderly man with a grey beard and round glasses' }], aud: [{ role: 'voice', who: '<Subject 1>' }] },
      shots: [{ frame: 'a medium shot', cam: 'static', what: '<Subject 1> opens a wooden door, sees the visitor and steps aside',
        lines: [{ who: '<Subject 1>', say: 'says', how: 'with a warm smile', words: 'Come in, the tea is still warm.' }] }] },
  ],
};
const vidLine = () => ({ who: '', say: 'says', how: '', lang: 'English', words: '' });
const vidShot = (at = '') => ({ at, frame: '', what: '', cam: '', size: '', speed: '', to: '', lines: [] });
const vidNote = () => ({ role: '', what: '', rel: 'full', detail: '', as: '', who: '' });
// A saved draft or an example, with every part the writer and the cards read.
function vidDraft(x) {
  const objs = l => (Array.isArray(l) ? l.filter(isObj) : []), d = isObj(x) ? x : {};
  const shots = objs(d.shots).map(s => ({ ...vidShot(), ...s, lines: objs(s.lines).map(l => ({ ...vidLine(), ...l })) }));
  const notes = Object.fromEntries(Object.entries(isObj(d.notes) ? d.notes : {}).filter(([, n]) => isObj(n)).map(([k, n]) => [k, { ...vidNote(), ...n }]));
  const next = isObj(d.next) ? d.next : {};
  return { style: '', summary: '', sound: '', music: '', ...d, shots: shots.length ? shots : [vidShot()], notes,
    next: { img: objs(next.img), vid: objs(next.vid), aud: objs(next.aud) }, tags: isObj(d.tags) ? d.tags : {} };
}
const vidSeconds = () => frameCount(+val('vSec')) / 24;   // what H3 makes: 5 s becomes 124 frames, 5.17 s
/* H3 always works at 24 fps and is never told the output rate, so the prompt's times stay on that clock.
   Another output rate only changes how fast the saved file plays, and its sound keeps its own speed. */
function vidLength() {
  const fps = +val('vFps') || 24, made = vidSeconds();
  return fps === 24 ? `The video is ${made.toFixed(2)} s long.` : `The video is ${made.toFixed(2)} s long at H3's 24 fps. Use that clock for the times here. `
    + `Your output is set to ${fps} fps, so the saved file plays in ${(made * 24 / fps).toFixed(2)} s${val('vAudio') ? ' and its sound will not match the picture' : ''}.`;
}
const vidText = x => String(x ?? '').trim().replace(/\s+/g, ' ');
const vidBare = x => vidText(x).replace(/[.,;:]+$/, '');
const vidList = xs => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
function vidStamp(sec) {
  const ms = Math.round((+sec || 0) * 1000), pad = (n, w) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 60000), 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`;
}
const vidSound = (text, empty) => { const t = vidText(text); return !t ? empty : /^(n\/?a|none|no (?:music|sound)|silence)\.?$/i.test(t) ? 'N/A' : bSent(t); };
/* The same words for a speaker mean the same person, who keeps one number: S1 is whoever speaks first. */
const vidWho = l => vidBare(l.who) || 'the speaker';
function vidSpeakers(b) {
  const ids = new Map();
  for (const l of b.shots.flatMap(s => s.lines)) {
    const who = vidWho(l).toLowerCase();
    if (vidText(l.words) && !ids.has(who)) ids.set(who, `S${ids.size + 1}`);
  }
  return ids;
}
function vidSpeech(l, ids, voices) {
  const who = bAddRef(vidWho(l)), key = vidWho(l).toLowerCase(), off = l.say === 'voiceover';
  const how = [voices[key] && `in the voice referenced from ${voices[key]}`, vidBare(l.how)].filter(Boolean).join(' ');
  return `${who.charAt(0).toUpperCase()}${who.slice(1)} (${ids.get(key)}) `
    + (off ? `says in an off-screen voiceover${how && ', ' + how}` : `${l.say || 'says'}${how && ' ' + how}`)
    + `: <d>[${vidText(l.lang) || 'English'}] ${vidText(l.words)}</d>${off ? ' while their lips remain completely closed.' : ''}`;
}
function vidCamera(s) {
  const c = VID_CAMERA[s.cam], to = c && (vidBare(s.to) || c.to);
  return !c ? '' : `The camera ${c.verb}${!c.fixed && s.size ? ` with ${s.size} amplitude` : ''}${!c.fixed && s.speed ? ` at ${s.speed} speed` : ''}${to && c.join ? c.join + to : ''}.`;
}
function vidShots(b, { style = '', opening = [], closing = '', voices = {} } = {}) {
  const ids = vidSpeakers(b);
  return b.shots.map((s, i) => {
    const look = [vidBare(style), s.frame].filter(Boolean).join(', '), what = vidText(s.what);
    return [`[Shot ${i + 1}]`, i ? `At ${vidStamp(s.at)}, the camera cuts to ${s.frame || 'a new view'}.` : look && bSent(look),
      ...(i ? [] : opening), what && bSent(what), vidCamera(s), ...s.lines.filter(l => vidText(l.words)).map(l => vidSpeech(l, ids, voices)),
      i === b.shots.length - 1 && closing].filter(Boolean).join(' ');
  });
}
const vidStarted = b => [b.style, b.summary, b.sound, b.music, ...b.shots.flatMap(s => [s.what, s.frame, s.cam, ...s.lines.map(l => l.words)]),
  ...(bldVariant() === 'ref' ? bldRefs(b).flatMap(r => [r.note.role, r.note.what, r.note.detail, r.note.who]) : [])].some(vidText);
function writeVideoPrompt(b) {
  if (!vidStarted(b)) return '';
  if (bldVariant() === 'ref') return writeRefPrompt(b);
  const vm = radio('vmode'), first = vm === 'first', both = vm === 'firstlast';
  const shots = vidShots(b, { style: b.style,
    opening: [first && 'The shot begins in the position and framing established by <Picture 1>, keeping its subjects, clothing, colours and setting.',
      both && 'The shot begins in the position and framing established by Picture 1.'],
    closing: both && 'By the end, everything settles into the pose, spacing and composition established by Picture 2.' });
  return [first && 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.',
    // MiniMax's own wording, dash included
    both && `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot ${shots.length}) aligns with the ${vidSeconds().toFixed(2)}-second mark of the target video.`,
    `integrated_multimodal_description: ${shots.join(' ')}`,
    `overall_soundscape: ${vidSound(b.sound, VID_SOUND)}`, `non_diegetic_music: ${vidSound(b.music, 'N/A')}`].filter(Boolean).join('\n\n');
}
const VID_SOUND = 'Natural sound that fits the place and the actions on screen.';
/* Every reference with its tag, its card's note and the part it plays. ComfyUI numbers a clip's own sound before
   the separate audio files. Notes are kept by file, so they stay with it when files are added, moved or removed. */
function bldRefs(b) {
  const out = [], times = {};
  const add = (kind, asset, tag, extra) => {
    const file = `${kind}:${asset.subfolder || ''}/${asset.filename}`, n = times[file] = (times[file] || 0) + 1, key = n > 1 ? `${file}#${n}` : file;
    out.push({ kind, asset, tag, key, note: b.notes[key] || (b.notes[key] = { ...vidNote(), ...b.next[kind]?.shift() }), ...extra });
  };
  let audio = 0;
  S.lists.refImg.forEach((a, i) => add('img', a, `<Picture ${i + 1}>`));
  S.lists.refVid.forEach((a, i) => { add('vid', a, `<Video ${i + 1}>`); if (val('refVidAudio')) add('snd', a, `<Audio ${++audio}>`, { video: out[out.length - 1] }); });
  S.lists.refAud.forEach(a => add('aud', a, `<Audio ${++audio}>`));
  for (const r of out) r.role = r.note.role || { snd: r.video?.role === 'edit' ? 'track' : 'none', aud: 'voice' }[r.kind] || 'subject';
  const own = out.filter(r => r.role === 'subject');
  // A view whose subject was removed still shows it, so it takes over rather than joining somebody else.
  for (const r of out) if (r.role === 'view') { r.of = r.note.as ? own.find(o => o.key === r.note.as) : own[0]; if (!r.of) r.role = 'subject'; }
  let n = 0;
  for (const r of out) if (r.role === 'subject' || r.role === 'style') r.subject = `<Subject ${++n}>`;
  for (const r of out) if (r.role === 'view') r.subject = r.of.subject;
  return out;
}
/* Adding, moving or removing a reference, or changing what it is for, renumbers the others. Text that names one
   has to follow, or "<Subject 2> waves" quietly becomes somebody else. A tag whose reference is gone reads <Subject ?>,
   unless a new reference took its number in the same step: that is a swap, and the text is meant for the new one. */
function bldFollowTags(b) {
  const refs = bldRefs(b), to = {};
  for (const r of refs) if (r.role === 'view') r.note.as = r.of.key;
  const now = Object.fromEntries(refs.map(r => [r.key, [r.tag, r.subject || r.tag, r.role === 'view']]));
  const swapped = Object.keys(now).filter(key => !b.tags[key]).flatMap(key => now[key]);
  // A subject's own reference decides where its tag goes, then other views of it, then the removed ones.
  const rank = ([key, old]) => (!now[key] ? 2 : old[2] ? 1 : 0);
  for (const [key, old] of Object.entries(b.tags).filter(([, old]) => Array.isArray(old)).sort((x, y) => rank(x) - rank(y)))
    for (const i of [1, 0]) to[old[i]] ??= now[key]?.[i] ?? (swapped.includes(old[i]) ? old[i] : String(old[i]).replace(/\d+/, '?'));
  if (Object.entries(to).some(([was, tag]) => was !== tag)) for (const k of ['style', 'summary', 'sound', 'music', 'shots', 'notes'])
    b[k] = JSON.parse(JSON.stringify(b[k]).replace(/<(?:Subject|Picture|Video|Audio) \d+>/g, t => to[t] ?? t));
  if (JSON.stringify(b.tags) !== JSON.stringify(now)) { b.tags = now; saveBld(); }
}
/* What a subject is, with its source next to the noun: "the woman in <Picture 1> with long hair". */
function refSubject(r, refs) {
  const from = vidList(refs.filter(x => x.subject === r.subject).map(x => x.tag)), what = vidBare(r.note.what);
  if (!what) return `the main subject of ${from}`;
  if (/<(?:Picture|Video) /.test(what)) return bAddRef(what);
  const [, noun, rest] = what.match(/^(.+?)((?:,|\s(?:with|wearing|holding|featuring)\s).*)?$/i), bare = noun.replace(/^(the|a|an)\s+/i, '');
  return `${/^[A-Z]/.test(bare) ? '' : 'the '}${bare} in ${from}${rest || ''}`;
}
function writeRefPrompt(b) {
  const refs = bldRefs(b), as = role => refs.filter(r => r.role === role), one = role => as(role)[0]?.tag;
  const ids = vidSpeakers(b), last = b.shots.length, voices = {}, defs = [], kept = [];
  const speaker = r => vidBare(r.note.who) || (ids.size === 1 ? vidWho(b.shots.flatMap(s => s.lines).find(l => vidText(l.words))) : 'the speaker');
  as('voice').forEach(r => { voices[speaker(r).toLowerCase()] = r.tag; });
  const edit = one('edit'), more = one('continue'), track = one('track'), styles = as('style').map(r => r.subject);
  const shots = vidShots(b, { voices, closing: one('last') && `The shot ends on ${one('last')}.`,
    opening: [one('first') && `The shot begins from ${one('first')}.`,
      edit && `The shot follows the action, camera movement and timing of ${edit}, with the changes described here.`,
      more && `The shot continues directly from the end of ${more}.`,
      one('camera') && `The camera movement, cuts and pacing follow ${one('camera')}.`,
      track && `${track} is heard from the start of the video to the end.`] });
  const seen = tag => shots.flatMap((s, i) => (s.includes(tag) ? [`[Shot ${i + 1}]`] : []));
  const sounds = refs.filter(r => ['voice', 'music', 'track', 'tune'].includes(r.role));
  const added = ids.size || vidText(b.sound) || vidText(b.music) || sounds.length > 1;   // more than the reused track
  const write = {
    subject(r, d) {
      defs.push(`${r.subject} is ${refSubject(r, refs)}.`);
      kept.push(`${r.subject}${seen(r.subject).length ? ` (appears in ${seen(r.subject).join(', ')})` : ''}: ${REF_KEPT[r.note.rel] || REF_KEPT.full} - `
        + ({ partial: d || 'the main features stay while the requested changes are applied', transfer: d || 'its main characteristic is transferred to the target subject',
          weak: d || 'only the general look and mood are followed' }[r.note.rel] || `kept as in ${vidList(refs.filter(x => x.subject === r.subject).map(x => x.tag))}`) + '.');
    },
    style(r, d, what) { defs.push(`${r.subject} is the visual style of ${r.tag}${what && ': ' + what}.`); kept.push(`${r.subject} (visual style): fully_preserved - the target video follows this style throughout.`); },
    first(r, d, what) { defs.push(`${r.tag} is the first frame of [Shot 1]${what && ', showing ' + what}.`); kept.push(`${r.tag} ([Shot 1] first frame): fully_preserved - the target video begins from this picture.`); },
    last(r, d, what) { defs.push(`${r.tag} is the last frame of [Shot ${last}]${what && ', showing ' + what}.`); kept.push(`${r.tag} ([Shot ${last}] last frame): fully_preserved - the target video ends on this picture.`); },
    edit(r, d) { defs.push(`${r.tag} is the source video for the target video edit.`); kept.push(`${r.tag} (source video): partially_preserved - ${d ? 'these stay as they are: ' + d : 'everything stays as it is except for the changes described'}.`); },
    continue(r) { defs.push(`${r.tag} is the source video that the target video continues.`); kept.push(`${r.tag} (source video): fully_preserved - the target video carries on from its last moment with the same people, place and look.`); },
    camera(r) { defs.push(`${r.tag} is the reference for the camera movement, cuts and pacing of the target video.`); kept.push(`${r.tag} (camera movement, cuts and pacing): fully_preserved - they are followed without copying what the clip shows.`); },
    voice(r) {
      const who = speaker(r), id = ids.get(who.toLowerCase());
      defs.push(`${r.tag} is the voice-timbre reference for ${bAddRef(who)}${id ? ` (${id})` : ''}.`);
      kept.push(`${r.tag}: reference - ${bAddRef(who)} follows the voice timbre and delivery of ${r.tag} without copying the original signal.`);
    },
    track(r) {
      defs.push(r.video ? `${r.tag} is the synchronized audio track of ${r.video.tag} and is reused in the target video.` : `${r.tag} is ${added ? 'reused in the audio track' : 'the complete audio track'} of the target video.`);
      kept.push(added ? `${r.tag}: partially_copy - ${r.tag} is reused, with the other sounds described here added to it.` : `${r.tag}: fully_copy - ${r.tag} is reused 1:1 as the target video's complete final audio track.`);
    },
    music(r) { defs.push(`${r.tag} is the background music of the target video.`); kept.push(`${r.tag}: partially_copy - ${r.tag} is reused as the music, with the other sounds of the video added to it.`); },
    tune(r, d, what) { defs.push(`${r.tag} is the reference for the music style of the target video${what && ': ' + what}.`); kept.push(`${r.tag}: reference - the music follows the instruments, tempo and rhythm of ${r.tag} without copying the original signal.`); },
  };
  // Subjects first, then whole pictures, clips and sounds, as MiniMax's own examples list them.
  for (const r of [...refs].sort((x, y) => !!y.subject - !!x.subject)) write[r.role]?.(r, vidBare(r.note.detail), vidBare(r.note.what));
  const tasks = REF_TASKS.filter(([, roles]) => refs.some(r => roles.includes(r.role))).map(([t]) => t);
  const lead = edit ? `The target video is an edited version of ${edit}.` : more ? `The target video continues ${more}.` : '', said = vidText(b.summary);
  const people = as('subject').map(r => r.subject);
  const summary = [lead, !said ? lead ? '' : `The target video shows ${vidList(people) || 'the scene described below'}.`
    : bSent(lead || /^the target video\b/i.test(said) ? said : `the target video ${said.charAt(0).toLowerCase()}${said.slice(1)}`)].filter(Boolean).join(' ');
  const look = [vidBare(b.style) && `The visual style of the target video is ${vidBare(b.style)}.`, styles.length ? `The visual style follows ${vidList(styles)}.` : '',
    !vidBare(b.style) && !styles.length && (edit || more) ? `The visual style matches ${edit || more}.` : ''].filter(Boolean).join(' ');
  const sound = [track && `${track} is reused as the audio track of the target video.`, vidText(b.sound) && vidSound(b.sound)].filter(Boolean).join(' ');
  const music = [one('music') && `${one('music')} is directly reused as the complete audience-only score.`, one('tune') && `The music follows the style of ${one('tune')} without copying it.`,
    vidText(b.music) && vidSound(b.music)].filter(Boolean).join(' ');
  return [['subject_definitions', defs], ['summary', [`[${tasks.join(' + ') || 'reference generation'}] ${summary}`]], ['retention_analysis', kept],
    ['detailed_description', [look, ...shots].filter(Boolean)], ['overall_soundscape', [sound || VID_SOUND]],
    ['non_diegetic_music', [music || (track ? `${added ? `Any music in ${track} is kept` : `${track} supplies the whole audio track`}. No other music is added.` : 'N/A')]]]
    .filter(([, lines]) => lines.length).map(([name, lines]) => `${name}:\n${lines.join('\n')}`).join('\n\n');
}
/* The first thing in a video draft that would confuse the model, or null. */
function vidWarning(b, txt) {
  const end = vidSeconds(), ref = bldVariant() === 'ref', refs = ref ? bldRefs(b) : [];
  for (let i = 1; i < b.shots.length; i++) {
    const at = +b.shots[i].at || 0, before = i > 1 ? +b.shots[i - 1].at || 0 : 0;
    if (at >= end) return `Shot ${i + 1} starts at ${at} s, but the video is ${end.toFixed(2)} s long. Start it earlier, or make the video longer under Canvas & Duration.`;
    if (at <= before) return `Shot ${i + 1} has to start after ${i > 1 ? `Shot ${i}, which starts at ${before} s` : 'the video begins'}.`;
  }
  const have = ref ? refs.flatMap(r => [r.tag, r.subject]) : { first: ['<Picture 1>'], firstlast: ['<Picture 1>', '<Picture 2>'] }[radio('vmode')] || [];
  const lost = (txt.match(/<(?:Subject|Picture|Video|Audio) (?:\d+|\?)>/g) || []).find(t => !have.includes(t));
  if (lost) return lost.includes('?') ? `${lost} in your text named a reference that is gone. Put in the right tag, or take it out.`
    : ref ? `The prompt mentions ${lost}, but no reference has that tag. Add it under Your references, or change the text.`
    : `The prompt mentions ${lost}, but this video type has no such ${/Picture/.test(lost) ? 'picture' : 'reference'}.`;
  const written = JSON.stringify(b.shots), idle = b.shots.some(s => vidText(s.what)) && refs.find(r => r.role === 'subject' && !written.includes(r.subject));
  return idle ? `${idle.subject} is not in any shot yet. Put its tag in the shot where it appears.` : null;
}
/* An example, typed text or a removed picture can leave the prompt naming a picture the model never gets. */
function bldMissingPicture(text) {
  if (!bldInstructs() || bldVariant() !== 'edit') return null;
  const have = (S.lists[S.mode] || []).length;
  const top = Math.max(0, ...[...text.matchAll(/\bimage (\d+)\b/gi)].map(m => +m[1]));
  return top > have ? { top, have } : null;
}
const assemblePrompt = () => (bldVideo() ? writeVideoPrompt : mossImage() ? writeMossPrompt : flux2Klein4B() ? writeFlux2Prompt : writeH3Prompt)(bldState());

function renderBuilder() {
  const host = $('#builder'), v = bldVariant();
  if (!host) return;
  if (v === 'ref') bldFollowTags(bldState());   // even while closed, so a draft keeps up with the composer
  const flux2 = flux2Klein4B(), family = imageFamily();
  $$('#bldBody [data-bld], #bldBody [data-family]').forEach(el => el.classList.toggle('hidden',
    (!!el.dataset.bld && !el.dataset.bld.split(' ').includes(v)) || (!!el.dataset.family && !el.dataset.family.split(' ').includes(family))));
  const b = bldState();
  for (const [id, key] of Object.entries(BLD_TEXT_FIELDS)) {
    const el = document.getElementById(id), v = b[key] ?? '';
    if (el && el.value !== v) el.value = v;   // don't reset the caret when re-rendering mid-typing
  }
  setVal('b-noText', !!b.noText); setVal('b-syncRatio', S.bld.syncRatio !== false);
  if (v === 't2i') {
    renderBChips('bType', BLD_TYPES.map(t => [t[0], t[1]]), b.type, x => { b.type = x; saveBld(); renderBuilder(); });
    // The compact models offer fewer canvas shapes, so only show the ones Use Prompt can set.
    const shapes = compactImage() ? BLD_RATIOS.filter(r => [...$('#aspect').options].some(o => o.value === r)) : BLD_RATIOS;
    renderBChips('bRatio', shapes.map(r => [r, r]), b.ratio || '',
      x => { b.ratio = b.ratio === x ? '' : x; saveBld(); renderBuilder(); });
    const t = BLD_TYPES.find(x => x[0] === b.type) || BLD_TYPES[0];
    $('#bOpenPreview').textContent = flux2 && FLUX2_STYLE[t[0]] ? `The prompt ends with “Style: ${FLUX2_STYLE[t[0]]}.”` : t[2] ? `The prompt starts “${t[2].trim()} …”` : 'The prompt starts with your Subject, word for word.';
    $('#bTextsT2i').classList.toggle('hidden', !flux2 && !!b.noText);
    $('[data-bld="t2i"] [data-addtext]').classList.toggle('hidden', !flux2 && !!b.noText);
  } else if (bldVideo()) { if (bldOpen()) renderVideoSteps(b); }   // cards hold media, so not on every keystroke in the composer
  else { $('#bRefineHint').classList.toggle('hidden', !b.refine); renderBSubs(b); renderBAdds(b); }
  if (!bldVideo()) renderBTexts(b);
  $('#bAppend').classList.toggle('hidden', bldVideo());   // a video prompt is one whole form; two in a row would confuse the model
  renderBExample();
  updateBldOut();
}
const bldOpen = () => !$('#builder').classList.contains('hidden');
function openBuilder() {
  $('#builder').classList.remove('hidden');
  renderBuilder();
  $('#bldBtn').setAttribute('aria-expanded', 'true');
  ($$('#bldBody .bstep:not(.hidden) textarea').find(el => el.offsetParent) || $('#bUse')).focus();
}
function closeBuilder() {
  if (!bldOpen()) return;
  $('#builder').classList.add('hidden');
  $('#bldBtn').setAttribute('aria-expanded', 'false');
  if (!$('#bldBtn').classList.contains('hidden')) $('#bldBtn').focus();
}
function renderBChips(hostId, pairs, cur, onPick) {
  const host = document.getElementById(hostId);
  host.innerHTML = '';
  pairs.forEach(([value, label]) => {
    const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = label;
    btn.classList.toggle('on', value === cur);
    btn.onclick = () => onPick(value);
    host.append(btn);
  });
}
function renderBExample() {
  const sel = $('#bExample'), list = bldExamples();
  sel.innerHTML = '<option value="">Examples…</option>'
    + list.map((x, i) => `<option value="${i}">${esc(x.label || 'Example ' + (i + 1))}</option>`).join('');
  const host = $('#bExList'); host.innerHTML = '';
  list.forEach((x, i) => {
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ghost';
    btn.textContent = x.label || 'Example ' + (i + 1);
    btn.onclick = () => bldExample(i);
    host.append(btn);
  });
}
function renderBSugg() {
  $$('#bldBody .bsugg[data-for]').forEach(host => {
    const cfg = BLD_SUGG[host.dataset.for], field = document.getElementById(host.dataset.for);
    host.innerHTML = '';
    cfg.list.forEach(snip => {
      const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = snip; btn.dataset.snip = snip;
      btn.onclick = () => { field.value = toggleSnip(field.value, snip, cfg.sep); syncBldField(field); };
      host.append(btn);
    });
  });
}
/* a suggestion chip is lit while its phrase is in the field */
function syncSnipChips() {
  $$('#bldBody .bsugg[data-for], #bldBody .bquick').forEach(host => {
    const card = host.closest('.bcard');
    const field = host.dataset.for ? document.getElementById(host.dataset.for)
      : $(card.classList.contains('badd') ? '[data-add="blend"]' : '.bdet input', card);
    if (!field) return;
    $$('button', host).forEach(btn => {
      const on = hasSnip(field.value, btn.dataset.snip);
      btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', on);
    });
  });
}
function renderBSubs(b) {
  const host = $('#bSubjects'), pics = S.lists[S.mode] || [], flux2 = bldInstructs();
  const hints = flux2 ? FLUX2_REL_HINT : BLD_REL_HINT, labels = flux2 ? FLUX2_DET_LABEL : BLD_DET_LABEL;
  while (b.subs.length < pics.length) b.subs.push({ what: '', rel: 'full', detail: '' });
  host.innerHTML = '';
  if (!pics.length) {
    host.innerHTML = `<div class="bempty"><p>Add the picture${S.mode === 'multi' ? 's' : ''} you want to edit first.</p>
      <button type="button" class="ghost" id="bAddPic">Add Picture${S.mode === 'multi' ? 's' : ''}…</button></div>`;
    $('#bAddPic').onclick = () => { const d = $(`[data-list="${S.mode}"] .drop`); if (d) d.click(); };
    return;
  }
  pics.forEach((pic, i) => {
    const s = b.subs[i] || (b.subs[i] = { what: '', rel: 'full', detail: '' });
    const card = document.createElement('div'); card.className = 'bcard';
    card.innerHTML = `<div class="bcardhead">
        ${pic.kind === 'image' ? `<img class="bthumb" src="${viewUrl(pic)}" alt="">` : ''}
        <span class="tag">${esc(pictureRef(i + 1))}</span>
        <span class="muted small bpicname" title="${esc(pic.filename)}">${esc(pic.filename)}</span></div>
      <label>What it shows
        <input class="bwhat" type="text" placeholder="the red cup on the left" value="${esc(s.what)}"
          title="You can name several pictures, e.g. “The woman in ${esc(pictureRef(1))} and the close-up in ${esc(pictureRef(2))}”"></label>
      <p class="bhint">What happens to it</p>
      <div class="seg brel">${Object.entries(BLD_RELS).map(([k, l]) =>
        `<label><input type="radio" name="brel${i}" value="${k}" ${s.rel === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <p class="bhint brelhint"></p>
      <label class="bdet"><span class="bdetlbl"></span>
        <input type="text" placeholder="${esc(hints[s.rel])}" value="${esc(s.detail)}"></label>
      <div class="presets bquick"></div>`;
    const what = $('.bwhat', card), det = $('.bdet input', card), quick = $('.bquick', card);
    const syncDetail = () => {
      $('.bdet', card).classList.toggle('hidden', s.rel === 'full');
      $('.bdetlbl', card).textContent = labels[s.rel] || '';
      $('.brelhint', card).textContent = BLD_REL_TIP[s.rel];
      quick.classList.toggle('hidden', s.rel !== 'partial');
    };
    syncDetail();
    (flux2 ? FLUX2_QUICK : BLD_QUICK).forEach(snip => {
      const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = snip; btn.dataset.snip = snip;
      btn.onclick = () => { s.detail = det.value = toggleSnip(det.value, snip, ', '); saveBld(); updateBldOut(); };
      quick.append(btn);
    });
    what.oninput = () => { s.what = what.value; saveBld(); updateBldOut(); };
    det.oninput = () => { s.detail = det.value; saveBld(); updateBldOut(); };
    $$('input[type=radio]', card).forEach(r => r.onchange = () => {
      s.rel = r.value; det.placeholder = hints[s.rel]; syncDetail(); saveBld(); updateBldOut();
    });
    host.append(card);
  });
}
function renderBAdds(b) {
  const host = $('#bAdds'), adds = b.adds || (b.adds = []);
  host.innerHTML = '';
  adds.forEach((a, i) => {
    const card = document.createElement('div'); card.className = 'bcard badd';
    card.innerHTML = `<div class="bcardhead"><b class="small">New ${i + 1}</b>
        <button type="button" class="ghost baddx" title="Remove" aria-label="Remove">${icon('x')}</button></div>`
      + BLD_ADD_FIELDS.map(([k, label, ph]) =>
        `<label>${label}<input type="text" data-add="${k}" placeholder="${esc(bldInstructs() ? ph.replace('<Subject 1>', 'the bench in image 1') : ph)}" value="${esc(a[k] || '')}"></label>`).join('')
      + '<div class="presets bquick baddchips"></div>';
    const blend = $('[data-add="blend"]', card), chips = $('.baddchips', card);
    BLD_ADD_BLEND.forEach(snip => {
      const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = snip; btn.dataset.snip = snip;
      btn.onclick = () => { blend.value = toggleSnip(blend.value, snip, ', '); syncBldField(blend); };
      chips.append(btn);
    });
    $('.baddx', card).onclick = () => { adds.splice(i, 1); saveBld(); renderBuilder(); };
    host.append(card);
  });
  $('#bAddObj').textContent = adds.length ? 'Add another new thing' : 'Add something new';
}
function renderBTexts(b) {
  const t2i = $('#bTextsT2i'), edit = $('#bTextsEdit');
  t2i.innerHTML = ''; edit.innerHTML = '';
  const host = bldVariant() === 't2i' ? t2i : edit;
  (b.texts || []).forEach((t, i) => {
    const row = document.createElement('div'); row.className = 'brow';
    row.innerHTML = `<label>Words <small class="muted">one line per printed line</small><textarea rows="2" placeholder="OPEN HOUSE 2027">${esc(t.text)}</textarea></label>
      <label>Where and how<input type="text" placeholder="across the top, in large red capitals" value="${esc(t.where)}"></label>
      <button type="button" class="ghost" title="Remove" aria-label="Remove">${icon('x')}</button>`;
    const [ta, where] = [$('textarea', row), $('input[type=text]', row)];
    ta.oninput = () => { t.text = ta.value; saveBld(); updateBldOut(); };
    where.oninput = () => { t.where = where.value; saveBld(); updateBldOut(); };
    $('button', row).onclick = () => { b.texts.splice(i, 1); saveBld(); renderBuilder(); };
    host.append(row);
  });
}
/* Video cards. A field writes straight into its object (el.bld) under the key in data-k; data-redraw marks the
   fields that change which other fields show. */
const bldOpts = (pairs, cur) => pairs.map(([v, l]) => `<option value="${esc(v)}"${v === (cur ?? '') ? ' selected' : ''}>${esc(l)}</option>`).join('');
const bldBind = (host, obj) => $$('[data-k]', host).forEach(el => { el.bld ??= obj; });
function bldField(el) {
  el.bld[el.dataset.k] = el.value;
  saveBld();
  if (!('redraw' in el.dataset)) { updateBldOut(); return; }
  const at = $$('#bldBody [data-k]').indexOf(el);
  renderBuilder();
  $$('#bldBody [data-k]')[at]?.focus();   // the cards were just rebuilt; the fields before this one are the same
}
const bldRemove = label => `<button type="button" class="ghost baddx" title="${label}" aria-label="${label}">${icon('x')}</button>`;
function renderVShots(b) {
  const host = $('#bShots');
  host.innerHTML = '';
  b.shots.forEach((s, i) => {
    const card = document.createElement('div'), c = VID_CAMERA[s.cam]; card.className = 'bcard bshot';
    card.innerHTML = `<div class="bcardhead"><b class="small">Shot ${i + 1}</b>
        ${i ? `<label class="bat">starts at <input type="number" data-k="at" min="0.1" max="15" step="0.1" value="${esc(s.at)}"> s</label>` : ''}
        ${b.shots.length > 1 ? bldRemove(`Remove shot ${i + 1}`) : ''}</div>
      <label>What happens<textarea rows="3" data-k="what" placeholder="a woman in a red raincoat runs across a wet street and stops under a shop awning">${esc(s.what)}</textarea></label>
      <div class="bvrow"><label>Framing <select data-k="frame">${bldOpts(VID_FRAMING, s.frame)}</select></label>
        <label>Camera <select data-k="cam" data-redraw>${bldOpts([['', 'Not set'], ...Object.entries(VID_CAMERA).map(([k, x]) => [k, x.label])], s.cam)}</select></label>
        ${c && !c.fixed ? `<label>How far <select data-k="size">${bldOpts([['', 'Normal'], ['small', 'A little'], ['large', 'A lot']], s.size)}</select></label>
        <label>How fast <select data-k="speed">${bldOpts([['', 'Normal'], ['slow', 'Slow'], ['fast', 'Fast']], s.speed)}</select></label>` : ''}
        ${c?.ask ? `<label class="bwide">${c.ask} <small class="muted">optional</small><input type="text" data-k="to" value="${esc(s.to)}"></label>` : ''}</div>
      <div class="blines"></div>
      <button type="button" class="ghost baddline">Add speech</button>`;
    s.lines.forEach((l, j) => {
      const row = document.createElement('div'); row.className = 'bvrow bline';
      row.innerHTML = `<label class="bwide">Who speaks <input type="text" data-k="who" list="bWho" placeholder="the woman in the raincoat, with a low, calm voice" value="${esc(l.who)}"></label>
        <label class="bwide">Exact words <input type="text" data-k="words" placeholder="We could just walk, you know." value="${esc(l.words)}"></label>
        <label>How <select data-k="say">${bldOpts(VID_SAY, l.say)}</select></label>
        <label>Language <input type="text" data-k="lang" list="bLangs" value="${esc(l.lang)}"></label>
        <label>Tone <small class="muted">optional</small><input type="text" data-k="how" placeholder="with a small laugh" value="${esc(l.how)}"></label>
        ${bldRemove('Remove speech')}`;
      bldBind(row, l);
      $('.baddx', row).onclick = () => { s.lines.splice(j, 1); saveBld(); renderBuilder(); $$('.bshot .baddline')[i]?.focus(); };
      $('.blines', card).append(row);
    });
    bldBind(card, s);
    $('.baddline', card).onclick = () => {
      s.lines.push(vidLine()); saveBld(); renderBuilder();
      [...$$('.bline [data-k="who"]', $$('#bShots .bshot')[i])].pop()?.focus();
    };
    if (b.shots.length > 1) $('.bcardhead .baddx', card).onclick = () => { b.shots.splice(i, 1); saveBld(); renderBuilder(); $('#bAddShot').focus(); };
    host.append(card);
  });
}
/* ComfyUI cuts a clip to the video's length and then down to 17k+5 frames, so the best match is the longest length
   the clip fills. A longer video would have no source for its last frames. It also reframes a clip of another shape. */
function vidMatch(a) {
  if (!a.dur || !a.w) return null;
  let frames = Math.min(362, Math.max(22, Math.round(a.dur * 24)));   // the slider's ends, 0.5 and 15 s
  while (frames % 17 !== 5) frames--;
  const shape = x => Math.abs(Math.log(x.split(':')[0] / x.split(':')[1] / (a.w / a.h)));
  return { frames, vSec: String(Math.floor(frames / 6) / 4),   // the slider's step just below; frameCount() rounds it back up
    vAspect: [...$('#vAspect').options].map(o => o.value).filter(x => /^\d+:\d+$/.test(x)).sort((x, y) => shape(x) - shape(y))[0] };
}
function renderVRefs(b) {
  const host = $('#bRefs'), refs = bldRefs(b), own = refs.filter(r => r.role === 'subject');
  host.innerHTML = refs.length ? '' : '<p class="bhint mb8">Add the pictures, clips or sounds the video should follow.</p>';
  for (const r of refs) {
    const card = document.createElement('div'), n = r.note, others = own.filter(o => o !== r); card.className = 'bcard bref';
    const roles = REF_ROLES[r.kind === 'snd' ? 'aud' : r.kind].filter(([k]) => k !== 'view' || others.length);
    const text = (k, label, ph) => `<label>${label}<input type="text" data-k="${k}" placeholder="${esc(ph)}" value="${esc(n[k])}"></label>`;
    const what = { img: 'a young woman with long dark hair and a blue cardigan', vid: 'the walking movement of the man' }[r.kind];
    const match = r.role === 'edit' && vidMatch(r.asset), differs = match && (frameCount(+val('vSec')) !== match.frames || val('vAspect') !== match.vAspect);
    card.innerHTML = `<div class="bcardhead">${r.kind === 'img' ? `<img class="bthumb" src="${viewUrl(r.asset)}" alt="">` : ''}
        <span class="tag">${esc(r.tag)}</span>${r.subject ? `<span class="tag">${esc(r.subject)}</span>` : ''}
        <span class="muted small bpicname" title="${esc(r.asset.filename)}">${r.video ? `sound of ${esc(r.video.tag)}` : esc(r.asset.filename)}</span></div>
      <label>What is it for? <select data-k="role" data-redraw>${bldOpts(roles, r.role)}</select></label>`
      + ({ subject: text('what', 'What it shows', what)
          + `<label>What happens to it <select data-k="rel" data-redraw>${bldOpts(Object.entries(BLD_RELS), n.rel)}</select></label>`
          + (n.rel === 'full' ? '' : text('detail', BLD_DET_LABEL[n.rel], { partial: 'her face and hair stay the same while her cardigan becomes dark green',
            transfer: 'the walking movement is given to <Subject 1>', weak: 'only the mood and the colours' }[n.rel])),
        view: `<label>Of which subject <select data-k="as" data-redraw>${bldOpts(others.map(o => [o.key, `${o.subject} ${vidText(o.note.what)}`]), r.of?.key)}</select></label>`,
        style: text('what', 'What the style is <small class="muted">optional</small>', 'loose ink lines with pale watercolour washes'),
        first: text('what', 'What it shows <small class="muted">optional</small>', 'a woman seated beside a café window'),
        last: text('what', 'What it shows <small class="muted">optional</small>', 'the empty chair beside the window'),
        edit: text('detail', 'What must stay the same', 'the people, their movements, the background and the camera movement')
          + (differs ? `<p class="bhint">This clip is ${r.asset.dur.toFixed(1)} s and ${r.asset.w}×${r.asset.h}. An edit works best at the same shape and the longest length H3 can fill from the clip.
            <button type="button" class="ghost small bmatch">Set the video to ${(match.frames / 24).toFixed(2)} s, ${esc(match.vAspect)}</button></p>` : ''),
        voice: text('who', 'Whose voice', 'the same words as under “Who speaks” in the shot').replace('data-k="who"', 'data-k="who" list="bWho"'),
        tune: text('what', 'What the music is like <small class="muted">optional</small>', 'a slow solo piano'),
      }[r.role] || '')
      + (r.kind === 'snd' && r.role === 'none' ? '<p class="bhint">H3 still hears it. To leave it out fully, untick “Use each reference video’s soundtrack” under References.</p>' : '');
    bldBind(card, n);
    $('[data-k="role"]', card).addEventListener('input', () => { if (!others.some(o => o.key === n.as)) n.as = ''; });   // its old subject may be gone
    const fit = $('.bmatch', card);
    if (fit) fit.onclick = () => { setVal('vSec', match.vSec); setVal('vAspect', match.vAspect); persistForm(); refresh(); $('#bAddShot').focus(); };
    host.append(card);
  }
  $$('[data-addref]').forEach(btn => btn.classList.toggle('hidden', S.lists[btn.dataset.addref].length >= pictureLimit(btn.dataset.addref)));
}
/* The steps differ between References and the other video types, so they are numbered as shown. */
function renderVideoSteps(b) {
  $$('#bldBody .bstep:not(.hidden)').forEach((el, i) => { el.dataset.step = i + 1; $('.num', el).textContent = i + 1; });
  const vm = radio('vmode');
  $('#bVLen').textContent = `${vidLength()} Change that under Canvas & Duration.`;
  $('#bVFrames').textContent = { first: '<Picture 1> is the first frame. Describe what happens next, not what the picture already shows.',
    firstlast: 'Picture 1 is the first frame and Picture 2 the last. Describe how one becomes the other. One shot works best.' }[vm] || '';
  $('#bVFrames').classList.toggle('hidden', !['first', 'firstlast'].includes(vm));
  if (vm !== 'ref') { renderVShots(b); return; }
  const refs = bldRefs(b), clip = refs.find(r => r.role === 'edit') || refs.find(r => r.role === 'continue');
  $('#bVSumHint').textContent = !clip ? 'Finish the sentence “The target video …”' : clip.role === 'edit' ? 'What is different from the clip, in a sentence.' : 'What happens after the clip ends, in a sentence.';
  $('#b-vsummary').placeholder = !clip ? 'shows <Subject 1> reading alone in <Subject 2>' : clip.role === 'edit' ? 'the red jacket is now dark green' : 'she opens the door and steps out into the snow';
  renderVRefs(b); renderVShots(b);
}
function updateBldOut() {
  const b = bldState(), txt = assemblePrompt();
  const vid = bldVideo();
  $('#bOut').textContent = txt || (vid ? `Your prompt appears here as you fill in the steps. Start with ${bldVariant() === 'ref' ? 'what each reference is for' : 'what happens in Shot 1'}.`
    : bldVariant() === 't2i'
    ? 'Your prompt appears here as you fill in the steps. Start with the Subject.'
    : 'Your prompt appears here as you fill in the steps. Start by saying what each picture shows.');
  $('#bOut').classList.toggle('muted', !txt);
  $('#bStart').classList.toggle('hidden', !!txt);
  $('#bSideActs').classList.toggle('hidden', !txt);
  $('#bUse').disabled = $('#bAppend').disabled = !txt;
  syncSnipChips();
  const est = Math.round(txt.length / 4);
  const neg = mossImage() && bldVariant() === 't2i' && txt ? mossNegative(b) : '';
  $('#bNeg').classList.toggle('hidden', !neg);
  $('#bNeg').textContent = neg ? `Negative prompt: ${neg}` : '';
  const flux2 = compactImage(), words = txt.split(/\s+/).filter(Boolean).length;
  $('#bCount').textContent = !txt ? '' : vid ? `${words} words · more detail helps` : !flux2 ? `≈ ${est} of 4096 tokens`
    : `${words} word${words === 1 ? '' : 's'}${bldVariant() !== 't2i' ? '' : mossImage() ? ' · more detail helps; Expand can add it' : ' · 30 to 80 suits most images'}`;
  $('#bCount').classList.toggle('warn', !flux2 && !vid && est > 3500);
  const bud = $('#bBudget');
  if (bud) {
    $('#bBudgetFill').style.width = Math.min(100, est / 4096 * 100) + '%';
    bud.classList.toggle('warn', est > 3500 && est <= 4096);
    bud.classList.toggle('over', est > 4096);
  }
  const c = bldVariant() === 'edit' && txt ? bldConflict(b) : null;
  const gap = bldMissingPicture(txt), odd = vid && txt ? vidWarning(b, txt) : null;
  $('#bWarn').classList.toggle('hidden', !c && !gap && !odd);
  if (vid) {
    $('#bWarn').textContent = odd || '';
    const who = new Set([...(bldVariant() === 'ref' ? bldRefs(b).flatMap(r => r.subject || []) : []), ...b.shots.flatMap(s => s.lines.map(l => vidText(l.who)))].filter(Boolean));
    $('#bWho').innerHTML = [...who].map(w => `<option value="${esc(w)}"></option>`).join('');
  } else if (gap) $('#bWarn').textContent = `The prompt mentions image ${gap.top}, but ${gap.have === 0 ? 'no pictures are' : gap.have === 1 ? 'only 1 picture is' : `only ${gap.have} pictures are`} added. `
    + (S.mode === 'i2i' ? 'Image to Image takes one picture; use Multi-image for more.' : 'Add the missing picture, or change the prompt.');
  else if (c) $('#bWarn').textContent = `“${c.word}” is ${c.kind}, so it touches the whole picture, `
    + 'but the prompt also asks for the rest to stay unchanged. The model usually does half of each. '
    + 'Name what stays instead, such as the buildings, the framing and the camera angle.';
  const filled = markBSteps(b);
  renderBTokChips();
  $('#bldSummary').textContent = `${filled.filter(Boolean).length} of ${filled.length} steps filled`;
}
/* per-step completion: number chip turns into a green check as each step gets filled; returns the flags */
function markBSteps(b) {
  const v = bldVariant(), flux2 = bldInstructs();
  const any = xs => xs.some(x => (x || '').trim());
  const filled = bldVideo() ? [...(v === 'ref' ? [bldRefs(b).some(r => r.note.role || vidText(r.note.what)), any([b.summary])] : []),
      any([b.style]), any(b.shots.map(s => s.what)), any([b.sound]), any([b.music])]
    : v === 't2i'
    ? [b.type, any([b.subject]), any([b.layout]), (!flux2 && !!b.noText) || (b.texts || []).some(t => (t.text || '').trim()), any([b.light]),
       (!flux2 && any([b.exclude])) || !!b.ratio]
    : [(b.subs || []).some(s => (s.what || '').trim()), any([flux2 ? b.instruction : b.target]), (b.adds || []).some(a => (a.what || '').trim()), any([b.changes]), (b.texts || []).some(t => (t.text || '').trim())];
  $$('#bldBody [data-step]').forEach(el =>
    el.classList.toggle('done', !el.classList.contains('hidden') && !!filled[+el.dataset.step - 1]));
  return filled;
}
/* one-click reference tags for the edit steps: inserts at the caret of the last focused field */
let bLastField = null;
document.addEventListener('focusin', e => { if (e.target.matches('#bldBody textarea, #bldBody input[type=text]')) bLastField = e.target; });
function renderBTokChips() {
  const row = $('#bTokRow');
  const pics = (S.lists[S.mode] || []).length;
  const tags = bldVideo() ? { ref: () => [...new Set(bldRefs(bldState()).filter(r => r.role !== 'none').map(r => r.subject || r.tag))],
      video: () => ({ first: ['<Picture 1>'], firstlast: ['Picture 1', 'Picture 2'] }[radio('vmode')] || []) }[bldVariant()]()
    : bldVariant() === 'edit' && pics
    ? [...Array.from({ length: pics }, (_, i) => pictureRef(i + 1)), ...(bldInstructs() ? [] : Array.from({ length: pics }, (_, i) => `<Subject ${i + 1}>`))]
    : [];
  $('#bTokWrap').classList.toggle('hidden', !tags.length);
  if (row.dataset.tags === tags.join(',')) return;   // no rebuild while typing: keeps focus safe
  row.dataset.tags = tags.join(',');
  row.innerHTML = '';
  tags.forEach(t => {
    const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = t;
    btn.onclick = () => insertTag(t);
    row.append(btn);
  });
}
function insertTag(t) {
  const el = bLastField && document.contains(bLastField) && bLastField.offsetParent ? bLastField : $(bldVideo() ? '#bShots textarea' : bldInstructs() ? '#b-instruction' : '#b-target');
  if (!el) return;
  const i0 = el.selectionStart ?? el.value.length, i1 = el.selectionEnd ?? i0;
  el.value = el.value.slice(0, i0) + t + el.value.slice(i1);
  el.focus();
  el.selectionStart = el.selectionEnd = i0 + t.length;
  syncBldField(el);
}
/* shared input pipeline for builder fields: state → save → live output */
function syncBldField(el) {
  if (el.bld) { bldField(el); return; }
  const b = bldState();
  if (el.id && BLD_TEXT_FIELDS[el.id]) b[BLD_TEXT_FIELDS[el.id]] = el.value;
  else if (el.dataset.add) {
    const a = (b.adds || [])[$$('#bAdds .badd').indexOf(el.closest('.badd'))]; if (a) a[el.dataset.add] = el.value;
  } else if (el.classList.contains('bwhat')) {
    const s = $$('#bSubjects .bcard').indexOf(el.closest('.bcard')); if (s >= 0) b.subs[s].what = el.value;
  } else if (el.closest('.brow')) {
    const row = el.closest('.brow'), i = [...$('#bTextsT2i').children, ...$('#bTextsEdit').children].indexOf(row);
    const t = bldState().texts[i]; if (t) { if (el.tagName === 'TEXTAREA') t.text = el.value; else t.where = el.value; }
  } else if (el.closest('.bdet')) {
    const s = $$('#bSubjects .bcard').indexOf(el.closest('.bcard')); if (s >= 0) b.subs[s].detail = el.value;
  }
  saveBld(); updateBldOut();
}
function applyBld(append) {
  const txt = assemblePrompt();
  if (!txt.trim()) return;
  const ta = $('#prompt');
  ta.value = append && ta.value.trim() ? `${ta.value.trimEnd()} ${txt}` : txt;
  S.promptSource = 'builder';
  const b = bldState();
  if (!append && mossImage() && bldVariant() === 't2i') setVal('mossNeg', mossNegative(b));
  if (!append && bldVariant() === 't2i' && b.ratio && val('b-syncRatio')) {
    const opt = [...$('#aspect').options].find(o => o.value.startsWith(b.ratio));
    if (opt) setVal('aspect', opt.value);
  }
  persistForm(); refresh();
  closeBuilder(); ta.focus();
  ta.classList.remove('flash'); void ta.offsetWidth; ta.classList.add('flash');
  setTimeout(() => ta.classList.remove('flash'), 1100);
  toast('ok', append ? 'Builder draft appended' : 'Prompt replaced', `${txt.length} characters · from the builder steps`);
}
async function bldExample(idx) {
  const ex = idx === '' ? null : bldExamples()[+idx];
  $('#bExample').value = '';
  if (!ex) return;
  if (assemblePrompt().trim()
    && !await confirmDialog('Replace your draft with this example?', 'The steps you filled in are replaced. The prompt box is not touched.', { okLabel: 'Load Example', danger: false })) return;
  const copy = JSON.parse(JSON.stringify(ex));
  S.bld[bldKey()] = bldVideo() ? vidDraft(copy) : Object.assign(bldBlank(bldVariant()), copy);
  saveBld(); renderBuilder();
}
async function bldGuide() {
  const kind = bldVariant() === 't2i' ? 't2i' : 'edit', flux2 = flux2Klein4B();
  const file = bldVideo() ? 'prompt-notes-video.md' : mossImage() ? 'prompt-notes-moss.md' : flux2 ? 'prompt-notes-flux2.md' : `prompt-guide-${kind}.md`;
  const title = bldVideo() ? 'MiniMax H3 video writing notes, based on MiniMax’s public guides' : mossImage() ? 'MOSS-Image writing notes, based on the authors’ public advice'
    : flux2 ? 'FLUX.2 writing notes, based on Black Forest Labs’ public advice'
    : `Official MiniMax H3-Image ${kind === 't2i' ? 'text-to-image' : 'image-edit'} prompt writing guide`;
  try {
    const r = await fetch('/docs/' + file);
    if (!r.ok) throw new Error();
    modal(`<b>${title}</b><pre>${esc(await r.text())}</pre>`);
  } catch { showErr('Guide file missing: docs/' + file); }
}

function imgCanvas() {
  const a = val('aspect');
  if (a === 'custom pixels') return [r32(+val('width')), r32(+val('height'))];
  let ratio = 1;
  if (a === 'source image') {
    const p = S.mode === 't2i' ? S.lists.control[0] || S.lists.regions[0] : S.lists[S.mode][0];
    if (!p?.w) return null;
    ratio = p.w / p.h;
  } else {
    const mm = a.match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
    if (mm) ratio = mm[1] / mm[2];
  }
  const area = +val('mp') * MB;
  return [r32(Math.sqrt(area * ratio)), r32(Math.sqrt(area / ratio))];
}
function adaptCanvas(ratio) {     // mirrors comfy_extras/nodes_minimax_h3.adapt_canvas, before rounding
  let w, h;
  if (ratio >= 1) { w = 768 * ratio; h = 768; } else { w = 768; h = 768 / ratio; }
  const cap = 768 * 1344;
  if (w * h > cap) { const s = Math.sqrt(cap / (w * h)); w *= s; h *= s; }
  return [w, h];
}
function vidCanvasFromAspect() {
  const a = val('vAspect');
  if (a === 'custom') return null;
  let ratio = 16 / 9;
  if (a === 'first') { const f = S.lists.first[0]; if (f?.w) ratio = f.w / f.h; }
  else { const [x, y] = a.split(':').map(Number); ratio = x / y; }
  let [w, h] = adaptCanvas(ratio);
  const size = val('vSize');
  if (size !== 'native') { const t = +size * MB; if (t < w * h) { const s = Math.sqrt(t / (w * h)); w *= s; h *= s; } }
  return [r32(w), r32(h)];
}
function updateCanvas() {
  if (S.mode === 'video') {
    const c = vidCanvasFromAspect();
    if (c) { setVal('vWidth', c[0]); setVal('vHeight', c[1]); }
    return;
  }
  const c = imgCanvas();
  $('#canvasOut').textContent = (c ? `≈ ${c[0]} × ${c[1]} px · ${(c[0] * c[1] / MB).toFixed(2)} MP (rounded to 32 px)`
    : 'Size follows Picture 1 once it is added.')
    + (officialImage() && +val('mp') < 16 ? ' H3 draws the finest detail at 16 MP, but takes longer.' : '')
    + (mossImage() && c && (c[0] * c[1] < 0.9 * MB || c[0] * c[1] > 2.1 * MB) ? ' MOSS-Image works best from 1 to 2 MP.' : '');
  $$('.presets [data-mp]').forEach(b => b.classList.toggle('on', +b.dataset.mp === +val('mp')));
}
function frameCount(sec) {
  let n = Math.max(5, Math.round(sec * 24));
  while (n % 17 !== 5) n++;
  return n;
}
function updateDuration() {
  const n = frameCount(+val('vSec'));
  $('#durOut').textContent = `${val('vSec')} s → ${n} frames · ${(n / 24).toFixed(2)} s at 24 fps` + (n > 362 ? ' · beyond trained range' : '');
  $$('#guides .fidx').forEach(updateGuideSec);
}

/* ───────── sampling presets ───────── */
function imageSize(mp) {   // custom pixels ignore megapixels, so go back to a ratio
  setVal('mp', mp);
  if (val('aspect') === 'custom pixels') setVal('aspect', S.mode === 't2i' ? (compactImage() ? '1:1' : '1:1 square') : 'source image');
}
function renderPresets() {
  const t = turboLora();
  const P = S.mode === 'video' ? [
    ['Template · 20 steps', () => { S.loras = []; setVal('steps', 20); setVal('sampler', 'res_multistep'); setVal('scheduler', 'simple'); setVal('shiftOn', false); }],
    t && ['Turbo LoRA @1.0 · 8 steps', () => { S.loras = [{ name: t, strength: 1 }]; setVal('steps', 8); }],
    ['Draft · 0.2 MP · 3 s', () => { setVal('vSize', '0.2'); setVal('vSec', 3); if (val('vAspect') === 'custom') setVal('vAspect', '16:9'); }],
    ['Final · native size', () => { setVal('vSize', 'native'); if (val('vAspect') === 'custom') setVal('vAspect', '16:9'); }],
  ] : [
    officialImage() && ['H3-Image official · 6 steps CFG1', () => { S.loras = []; setVal('steps', 6); setVal('sampler', 'euler'); setVal('scheduler', 'simple'); }],
    flux2Klein4B() && [flux2Distilled() ? 'Klein distilled, 4 steps CFG1' : 'Klein base, 20 steps CFG5', () => { S.loras = []; setFlux2Defaults(); }],
    mossImage() && [`MOSS-Image, ${MOSS_TASKS[mossTask()].steps} steps CFG${MOSS_TASKS[mossTask()].cfg}`, () => { S.loras = []; setMossDefaults(); }],
    mossImage() && S.mode === 't2i' && ['Slower · 50 steps CFG3', () => { setVal('steps', 50); setVal('sampler', 'euler'); setVal('scheduler', 'simple'); setVal('mossCfg', 3); }],
    !compactImage() && ['Quality · 50 steps, no LoRA', () => { S.loras = []; setVal('steps', 50); setVal('sampler', 'er_sde'); setVal('scheduler', 'simple'); }],
    !compactImage() && t && ['Turbo · Larry v4 @0.38 · 20 steps', () => { S.loras = [{ name: t, strength: 0.38 }]; setVal('steps', 20); }],
    !compactImage() && t && ['Preview · 1 MP turbo', () => { S.loras = [{ name: t, strength: 0.38 }]; setVal('steps', 20); setVal('mp', 1); }],
    officialImage() && ['Draft · 4 MP', () => imageSize(4)],
    officialImage() ? ['Final · 16 MP, slower', () => imageSize(16)]
      : mossImage() ? ['Small text · 2 MP', () => imageSize(2)] : ['Final · 3 MP', () => imageSize(3)],
  ];
  $('#presetBtns').innerHTML = '';
  P.filter(Boolean).forEach(([label, fn]) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.onclick = () => { const before = val('mp'); fn(); if (val('mp') !== before) S.mpChosen = true;
      renderLoras(); persistForm(); refresh(); };
    $('#presetBtns').append(b);
  });
}

/* ───────── LoRA stack ───────── */
function trimForeignLoras() {
  const kept = S.loras.filter(l => loraFits(l.name));
  if (kept.length === S.loras.length) return false;
  S.loras = kept;
  renderLoras();
  return true;
}

function renderLoras() {
  const files = loraFiles(), host = $('#loras');
  host.innerHTML = '';
  S.loras.forEach((l, i) => {
    const row = document.createElement('div'); row.className = 'lrow';
    row.innerHTML = `<label>LoRA ${i + 1}<select>${files.map(f => `<option ${f === l.name ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
      <label>Strength<input type="number" step="0.01" min="-20" max="20" value="${esc(l.strength)}"></label>
      <button type="button" class="ghost" title="Remove" aria-label="Remove">${icon('x')}</button>`;
    const [sel, num] = [$('select', row), $('input', row)];
    sel.onchange = () => { l.name = sel.value; persistForm(); };
    num.oninput = () => { l.strength = +num.value; persistForm(); };
    $('button', row).onclick = () => { S.loras.splice(i, 1); renderLoras(); persistForm(); };
    host.append(row);
  });
}

/* ───────── asset slots ───────── */
async function upload(file) {
  const fd = new FormData();
  fd.append('image', file); fd.append('type', 'input'); fd.append('overwrite', 'false');
  const j = await api('upload/image', { method: 'POST', body: fd });
  const a = { filename: j.name, subfolder: j.subfolder || '', type: 'input', kind: kindOf(j.name) };
  return measure(a);
}
function measure(a) {
  return new Promise(res => {
    if (a.kind === 'image') { const im = new Image(); im.onload = () => res({ ...a, w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res(a); im.src = viewUrl(a); }
    else if (a.kind === 'video') { const v = document.createElement('video'); v.preload = 'metadata';
      v.onloadedmetadata = () => res({ ...a, w: v.videoWidth, h: v.videoHeight, dur: v.duration }); v.onerror = () => res(a); v.src = viewUrl(a); }
    else res(a);
  });
}
// Slot videos play while hovered. Delegated, because the page's CSP refuses inline handlers.
document.addEventListener('mouseover', e => { if (e.target.matches?.('video.thumb')) e.target.play().catch(() => {}); });
document.addEventListener('mouseout', e => { if (e.target.matches?.('video.thumb')) e.target.pause(); });
function mediaEl(a) {
  if (a.kind === 'video') return `<video class="thumb" src="${viewUrl(a)}" muted loop></video>`;
  if (a.kind === 'audio') return `<div class="audio"><span>${esc(a.filename)}</span><audio controls preload="none" src="${viewUrl(a)}"></audio></div>`;
  return `<img class="thumb" src="${viewUrl(a)}" alt="">`;
}
function slotEl(a, tag, onRemove) {
  const d = document.createElement('div'); d.className = 'slot';
  const dims = a.w ? `${a.w}×${a.h}` + (a.dur ? ` · ${a.dur.toFixed(1)}s` : '') : '';
  d.innerHTML = `<div class="thumb-wrap">${mediaEl(a)}<button type="button" class="x" title="Remove" aria-label="Remove" draggable="false">${icon('x')}</button></div><div class="cap"><code>${esc(tag || '')}</code><span class="muted">${esc(dims)}</span></div>`;
  d.title = a.filename;
  $('.x', d).onclick = e => { e.stopPropagation(); onRemove(); };
  return d;
}
function dropEl(kind, multiple, onFiles) {
  const d = document.createElement('div'); d.className = 'drop';
  const accept = { image: 'image/*', video: 'video/*', audio: 'audio/*' }[kind];
  d.innerHTML = `<b>+</b>Drop or click to add ${kind}${multiple ? 's' : ''}`;
  d.onclick = () => { const fp = $('#filePick'); fp.accept = accept; fp.multiple = multiple;
    fp.onchange = () => { onFiles([...fp.files]); fp.value = ''; }; fp.click(); };
  d.ondragover = e => { e.preventDefault(); d.classList.add('over'); };
  d.ondragleave = () => d.classList.remove('over');
  d.ondrop = e => {
    e.preventDefault(); d.classList.remove('over');
    const ref = e.dataTransfer.getData('application/x-h3asset');
    if (ref) onFiles([], JSON.parse(ref)); else onFiles([...e.dataTransfer.files]);
  };
  return d;
}
async function addFiles(key, files, asset) {
  const max = pictureLimit(key), list = S.lists[key];
  try {
    const items = asset ? [await measure(asset)] : await Promise.all(files.slice(0, max - list.length).map(upload));
    if (max === 1) list.splice(0, list.length);
    list.push(...items.slice(0, max - list.length));
  } catch (e) { showErr('Upload failed: ' + e.message); }
  followPicture(key);
  changed();
}
function renderList(key) {
  const host = $(`[data-list="${key}"]`), list = S.lists[key];
  const max = pictureLimit(key), kind = host.dataset.kind, tagName = host.dataset.tag;
  host.innerHTML = '';
  list.forEach((a, i) => {
    let tag = !tagName ? '' : ['i2i', 'multi'].includes(key) ? pictureRef(i + 1) : `<${tagName} ${i + 1}>`;
    if (key === 'refAud') tag = `<Audio ${(val('refVidAudio') ? S.lists.refVid.length : 0) + i + 1}>`;
    const el = slotEl(a, tag, () => { list.splice(i, 1); changed(); });
    if (max > 1) {
      el.draggable = true;
      el.ondragstart = e => e.dataTransfer.setData('text/x-slot', `${key}:${i}`);
      el.ondragover = e => { if (e.dataTransfer.types.includes('text/x-slot')) { e.preventDefault(); el.classList.add('dragover'); } };
      el.ondragleave = () => el.classList.remove('dragover');
      el.ondrop = e => {
        e.preventDefault(); el.classList.remove('dragover');
        const [k, j] = e.dataTransfer.getData('text/x-slot').split(':');
        if (k !== key) return;
        const [moved] = list.splice(+j, 1); list.splice(i, 0, moved); changed();
      };
    }
    host.append(el);
  });
  if (list.length < max) host.append(dropEl(kind, max - list.length > 1, (files, asset) => addFiles(key, files, asset)));
}

/* keyframe guides */
function updateGuideSec(inp) {
  const n = frameCount(+val('vSec')), f = +inp.value, idx = f < 0 ? n + f : f;
  inp.closest('.grow').querySelector('.gsec').textContent = `= ${(idx / 24).toFixed(2)} s` + (idx >= n || idx < 0 ? ' (outside clip)' : '');
}
function renderGuides() {
  const host = $('#guides'); host.innerHTML = '';
  S.guides.forEach((g, i) => {
    const row = document.createElement('div'); row.className = 'grow';
    const left = g.asset ? slotEl(g.asset, g.kind === 'audio' ? 'audio guide' : 'image guide', () => { g.asset = null; changed(); })
      : dropEl(g.kind, false, async (files, asset) => {
        try { g.asset = asset || (files[0] && await upload(files[0])) || null; } catch (e) { showErr('Upload failed: ' + e.message); }
        changed(); });
    row.append(left);
    const mid = document.createElement('div'); mid.className = 'fi';
    mid.innerHTML = `<label>Frame index <small>(negative = from end)</small><input class="fidx" type="number" min="-9999" max="9999" value="${esc(g.frame)}"></label><span class="muted small gsec"></span>`;
    row.append(mid);
    const x = document.createElement('button'); x.type = 'button'; x.className = 'ghost'; x.innerHTML = icon('x');
    x.title = 'Remove guide'; x.setAttribute('aria-label', 'Remove guide');
    x.onclick = () => { S.guides.splice(i, 1); changed(); };
    row.append(x);
    const inp = $('.fidx', mid);
    inp.oninput = () => { g.frame = +inp.value; updateGuideSec(inp); persistAssets(); };
    host.append(row); updateGuideSec(inp);
  });
}
function changed() {
  if (mossImage() && S.mode === 't2i') fillModeOptions();   // "source image" comes and goes with the followed picture
  Object.keys(S.lists).forEach(renderList);
  renderGuides();
  persistAssets();
  refresh();
}

/* ───────── MOSS-Image panels: follow a picture, layout boxes, Expand ───────── */
const CTL_LABEL = { outline: 'outline', depth: 'depth', map: 'depth map' };
const CTL_HINT = {
  depth: 'Keeps the pose, the arrangement and how far away things are. The prompt decides everything else.',
  outline: 'Keeps only the silhouette. It only works when open sky is behind the subject; otherwise the outline is blank, so use depth.',
  map: 'Use this when the file is already a depth map: near is white, far is black.',
  idea: 'The image model never sees it. Expand reads it and describes it in your prompt.',
};
/* Adding the first picture to follow, or removing the last, changes the recommended settings.
   S.mossTask is the task the form is set up for; custom sampling is left alone. */
function syncMossTask() {
  if (!mossImage() || S.mossTask === mossTask()) return;
  S.mossTask = mossTask();
  if (isMossDefaultSampling(val('steps'), val('sampler'))) { setMossDefaults(); persistForm(); }
}
function followPicture(key) {
  if (!['control', 'regions'].includes(key) || !S.lists[key].length) return;
  fillModeOptions();
  if (val('aspect') !== 'custom pixels') setVal('aspect', 'source image');
  persistForm();
}
// Undo is offered only while the box still holds the expanded text, whatever else may have replaced it.
const canUndoExpand = () => canExpand() && !!S.expanded && val('prompt') === S.expanded.after;
function syncMossPanels() {
  $('#expandBtn').classList.toggle('hidden', !canExpand());
  $('#undoExpand').classList.toggle('hidden', !canUndoExpand());
  syncExpandMenu();
  if (!mossImage() || S.mode !== 't2i') return;
  $('#ctlHint').textContent = CTL_HINT[val('ctlKind')];
  $('#ctlTuning').classList.toggle('hidden', !mossControl());
  syncLayoutStage();
}

const BOX_KINDS = { text: 'Text', object: 'Object', character: 'Person or character' };
const clampBox = b => {
  const n = (v, lo, hi) => Math.round(Math.min(hi, Math.max(lo, Number(v) || 0)) * 10) / 10;
  b.w = n(b.w, 2, 100); b.h = n(b.h, 2, 100); b.x = n(b.x, 0, 100 - b.w); b.y = n(b.y, 0, 100 - b.h);
  return b;
};
function addBox(box = {}) {
  const step = (S.layout.length % 5) * 8;
  S.layout.push(clampBox({ kind: 'object', desc: '', text: '', x: 10 + step, y: 10 + step, w: 45, h: 30, ...box }));
  S.layoutSel = S.layout.length - 1;
  renderLayout(); persistForm(); refresh();
}
function renderLayout() {
  const host = $('#layCards'); host.innerHTML = '';
  S.layout.forEach((b, i) => {
    const card = document.createElement('div'); card.className = 'bcard laycard';
    card.innerHTML = `<div class="bcardhead"><b class="small">Box ${i + 1}</b>
        <select aria-label="What box ${i + 1} holds">${Object.entries(BOX_KINDS).map(([k, l]) => `<option value="${k}" ${b.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button type="button" class="ghost" title="Remove" aria-label="Remove box ${i + 1}">${icon('x')}</button></div>
      <label class="laywords">Words <small class="muted">exactly as they should appear</small><textarea rows="2" data-box="text" placeholder="OPEN DAY">${esc(b.text)}</textarea></label>
      <label><span class="laydesc"></span><textarea rows="2" data-box="desc">${esc(b.desc)}</textarea></label>
      <div class="laypos">${[['x', 'Left %'], ['y', 'Top %'], ['w', 'Width %'], ['h', 'Height %']].map(([k, l]) =>
        `<label>${l}<input type="number" data-box="${k}" min="0" max="100" step="1" value="${esc(b[k])}"></label>`).join('')}</div>`;
    const kind = $('select', card), syncKind = () => {
      $('.laywords', card).classList.toggle('hidden', b.kind !== 'text');
      $('.laydesc', card).textContent = b.kind === 'text' ? 'How the words look' : 'What goes here';
      $('[data-box="desc"]', card).placeholder = b.kind === 'text' ? 'large dark green serif capitals, no panel behind' : 'a white ceramic cup with a speckled glaze, seen from the front';
    };
    syncKind();
    kind.onchange = () => { b.kind = kind.value; syncKind(); persistForm(); refresh(); };
    $$('[data-box]', card).forEach(el => {
      const key = el.dataset.box, number = el.type === 'number';
      el.oninput = () => { if (!number) { b[key] = el.value; persistForm(); } };
      if (number) el.onchange = () => { b[key] = el.value; clampBox(b); persistForm(); syncLayoutStage(); };
    });
    card.addEventListener('focusin', () => { S.layoutSel = i; syncLayoutStage(); });
    $('button', card).onclick = () => { S.layout.splice(i, 1); S.layoutSel = -1; renderLayout(); persistForm(); refresh(); };
    host.append(card);
  });
  syncLayoutStage();
}
/* Positions only, so typing in a card never loses focus. */
function syncLayoutStage() {
  const stage = $('#layStage'), c = imgCanvas() || [1, 1];
  stage.style.aspectRatio = `${c[0]} / ${c[1]}`;
  stage.style.width = `min(100%, ${Math.round(340 * c[0] / c[1])}px)`;   // at most 340 px tall, always in the canvas's shape
  $('#layEmpty').classList.toggle('hidden', !!S.layout.length);
  $$('.laybox', stage).forEach(el => el.remove());
  S.layout.forEach((b, i) => {
    const el = document.createElement('div');
    el.className = `laybox ${b.kind}${i === S.layoutSel ? ' on' : ''}`; el.dataset.i = i;
    el.style.cssText = `left:${+b.x || 0}%;top:${+b.y || 0}%;width:${+b.w || 0}%;height:${+b.h || 0}%`;
    el.innerHTML = `<span>${i + 1}</span><i></i>`;
    stage.append(el);
    const card = $$('#layCards .laycard')[i];
    if (card) { card.classList.toggle('on', i === S.layoutSel); $$('.laypos input', card).forEach(inp => { if (inp !== document.activeElement) inp.value = b[inp.dataset.box]; }); }
  });
}
/* Drag a box to move it, its corner to resize it, or an empty spot to draw a new one. */
function layoutPointer(e) {
  if (e.button) return;
  const stage = $('#layStage'), at = ev => { const r = stage.getBoundingClientRect();
    return [100 * (ev.clientX - r.left) / r.width, 100 * (ev.clientY - r.top) / r.height]; };
  const hit = e.target.closest('.laybox'), [x0, y0] = at(e);
  e.preventDefault();
  let move, end;
  if (hit) {
    S.layoutSel = +hit.dataset.i;
    const b = S.layout[S.layoutSel], from = { ...b }, resize = e.target.tagName === 'I';
    move = (x, y) => {
      if (resize) { b.w = Math.min(from.w + x - x0, 100 - b.x); b.h = Math.min(from.h + y - y0, 100 - b.y); }
      else { b.x = from.x + x - x0; b.y = from.y + y - y0; }
      clampBox(b); syncLayoutStage();
    };
    end = persistForm; syncLayoutStage();
  } else {
    const ghost = document.createElement('div'), cut = v => Math.min(100, Math.max(0, v)); let box = null;
    ghost.className = 'laybox draft'; stage.append(ghost);
    move = (x, y) => {
      box = { x: Math.min(x0, cut(x)), y: Math.min(y0, cut(y)), w: Math.abs(cut(x) - x0), h: Math.abs(cut(y) - y0) };
      ghost.style.cssText = `left:${+box.x || 0}%;top:${+box.y || 0}%;width:${+box.w || 0}%;height:${+box.h || 0}%`;
    };
    end = () => { ghost.remove(); if (box && box.w > 3 && box.h > 3) addBox(box); };
  }
  const onMove = ev => move(...at(ev));
  const onUp = () => { removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp); end(); };
  addEventListener('pointermove', onMove); addEventListener('pointerup', onUp); addEventListener('pointercancel', onUp);
}

/* Expand: Qwen3.5 9B turns a short idea into the long description these image models were trained on.
   MOSS-Image already uses it as its text encoder; for H3 it is a separate file, the one ComfyUI's
   official H3 workflow expands prompts with. H3_EXPAND is our own wording, based on the vendored
   MIT-licensed guide. Thinking stays off: it took ten times as long without better pictures. The result lands in the prompt box to be read and
   changed before anything is generated. */
const MOSS_EXPAND = `You write captions for an image model. Turn the user's request into one detailed English description of the finished picture.

Reply with the caption only: no title, notes, options, markdown or questions.

- Open with the medium and the subject, for example "A studio photograph of ..." or "A flat vector poster of ...".
- Describe what is visible, never what to do. The result is a picture, not an instruction.
- Keep every fact the user gave: subjects, number of things, actions, colours, style, layout and anything they want left out. Do not add people, brands, dates, prices or claims they did not mention.
- Fill the gaps with visible detail only where it helps: appearance and materials, pose and hands, foreground and background, camera distance and angle, where the light comes from and how it falls, palette and texture.
- Copy every piece of wording that should appear in the picture exactly, in its original language, inside double quotes. Say where each one sits, how large it is, and its typeface and colour. Never repeat one, and never add wording the user did not ask for.
- Do not mention image size, aspect ratio, resolution or quality words such as "masterpiece" or "8k".
- If a picture is supplied, describe its subject, clothing, pose, setting, palette, light and style as part of the caption, changed as the user asks. Do not refer to "the reference".
- Write 150 to 300 words of flowing prose in two or three paragraphs. Every sentence must add something visible.`;
const H3_EXPAND = `You write prompts for an image model. Turn the user's request into one complete English description of the finished picture.

Reply with the description only: no title, notes, options, markdown or questions.

- Open with what the picture is and its main subject, such as "A naturalistic photograph of ..." or "A clean 16:9 sales dashboard ...". Then give the layout, the details and the light.
- Describe what is visible, never what to do. Keep every fact the user gave: names, counts, data, colours, style, medium, left and right, and anything they want left out.
- For a scene, show one frozen moment. Say where the camera is, what each subject is doing, what hands and feet touch, what is in front and behind, and where the light comes from.
- For a poster, chart, screen or other design, go through the regions in reading order and give each one its real content. Write the actual words, never "some text" or "a few icons". Bars and values must match the numbers given.
- Put every word that appears in the picture in double quotes, spelled exactly as the user wrote it and in its language. Say where it sits, how large it is, and its lettering and colour. Mention each piece of wording once.
- Do not invent dates, prices, statistics, brands or extra people. If the request has no wording in it, end with "The image contains no text, letters or numbers."
- Choose concrete materials, colours and textures over words like "premium", "stunning" or "8k". Respect a minimal design instead of filling it.
- Write 150 to 350 words of flowing prose. Every sentence must add something visible.`;
const EXPAND = { moss: { type: 'moss_image', system: MOSS_EXPAND, top_k: 64, min_p: 0.05 }, h3: { type: 'minimax', system: H3_EXPAND, top_k: 20, min_p: 0 } };
const isEditMode = () => ['i2i', 'multi'].includes(S.mode);
const canExpand = () => S.mode === 't2i' ? !!EXPAND[imageFamily()] : isEditMode() && imageFamily() === 'h3';
// H3 edits follow MiniMax's whole edit guide: in blind tests it beat a condensed version of it.
async function expandInstructions() {
  if (!isEditMode()) return EXPAND[imageFamily()].system;
  const r = await fetch('/docs/prompt-guide-edit.md');
  if (!r.ok) throw new Error('the edit guide could not be read');
  const guide = await r.text();
  return guide.slice(guide.indexOf('\n# ') + 1).trim() + `\n\n## Your task\n\nLook at the supplied pictures and turn the user's request into one complete edit prompt in English, following the guide. Reply with the prompt only: no title, notes, options, markdown or questions.`;
}
const expandModels = () => opts('CLIPLoader', 'clip_name').filter(isMossTextEncoderName);
// MOSS-Image reuses its own encoder, which it loads anyway.
const autoExpandModel = () => mossImage() ? val('te') : defaultMossTextEncoder(expandModels());
const expandEncoder = () => expandModels().includes(S.expandModel) ? S.expandModel : autoExpandModel();
function syncExpandMenu() {
  $('#expandPick').classList.toggle('hidden', !canExpand());
  if (!canExpand()) return;
  const auto = autoExpandModel(), el = $('#expandModel');
  el.innerHTML = `<option value="">${esc(auto ? `Automatic · ${auto}` : 'No Qwen3.5 9B file found')}</option>`
    + expandModels().map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  el.value = expandModels().includes(S.expandModel) ? S.expandModel : '';
}
const quotedWords = text => [...text.matchAll(/"([^"]+)"|“([^”]+)”/g)].map(m => (m[1] || m[2]).trim()).filter(Boolean);
function missingWords(before, after) {
  const flat = t => t.replace(/\s+/g, ' ').trim(), text = flat(after);
  // A quote may come back as separate lines of lettering, so each sentence or line counts on its own.
  const kept = w => text.includes(flat(w)) || w.split(/[.!?]\s+|\n/).map(flat).filter(Boolean).every(part => text.includes(part));
  return [...new Set(quotedWords(before))].filter(w => !kept(w));
}
function buildExpand(prompt, pictures, seed, system) {
  const g = Graph(), how = EXPAND[imageFamily()];
  const clip = g.add('CLIPLoader', { clip_name: expandEncoder(), type: how.type, device: 'default' });
  const inputs = { clip: L(clip), prompt, max_length: 2048, thinking: false, use_default_template: true, mtp: 'auto',
    system_prompt: L(g.add('PrimitiveStringMultiline', { value: system })),
    sampling_mode: 'on', 'sampling_mode.temperature': 0.7, 'sampling_mode.top_k': how.top_k, 'sampling_mode.top_p': 0.95, 'sampling_mode.min_p': how.min_p,
    'sampling_mode.repetition_penalty': 1, 'sampling_mode.presence_penalty': 0, 'sampling_mode.seed': seed };
  pictures.forEach((a, i) => { inputs[`images.image${i + 1}`] = L(g.add('ImageScaleToTotalPixels', {
    image: L(g.add('LoadImage', { image: loaderName(a) })), upscale_method: 'lanczos', megapixels: 1, resolution_steps: 32 })); });
  g.add('PreviewAny', { source: L(g.add('TextGenerateV2', inputs)) });
  return g.p;
}
// How long Expand gives the text model once ComfyUI is working on it. Time spent queued behind
// image runs does not count. Loading the 7.3 GB model and writing the prompt takes a minute or
// two on a pilot machine; past this limit the job is stopped rather than left spinning.
const EXPAND_RUN_MS = 10 * 60 * 1000;
async function waitForText(id, limitMs = EXPAND_RUN_MS) {
  let started = null;
  for (;;) {
    await new Promise(r => setTimeout(r, 500));
    const h = (await api('history/' + id))[id];
    if (h?.status?.status_str === 'error') {
      const m = (h.status.messages || []).find(x => x[0] === 'execution_error');
      throw new Error(m ? m[1].exception_message : 'Interrupted');
    }
    if (h?.status?.completed) return Object.values(h.outputs || {}).flatMap(o => o.text || []).join('\n').trim();
    if (!h) {
      const q = await api('queue');   // a cleared queue leaves no history
      const running = q.queue_running.some(x => x[1] === id);
      if (!running && !q.queue_pending.some(x => x[1] === id) && !(await api('history/' + id))[id]) throw new Error('Removed from the queue');
      if (running) started ??= Date.now();
      if (started !== null && Date.now() - started > limitMs) {
        await post('interrupt', { prompt_id: id }).catch(() => {});   // stops this job only, not someone's image run
        throw new Error(`the text model gave no answer within ${limitMs / 60000} minutes, so it was stopped`);
      }
    }
  }
}
async function expandPrompt() {
  const before = val('prompt'), family = imageFamily(), btn = $('#expandBtn');
  const sources = () => isEditMode() ? S.lists[S.mode] : family === 'moss' && val('ctlKind') === 'idea' ? S.lists.control.slice(0, 1) : [];
  const pictures = [...sources()], mode = S.mode;
  showErr('');
  if (isEditMode() && !pictures.length) return showErr('Add the picture to edit first, so Expand can look at it.');
  if (!before.trim() && (isEditMode() || !pictures.length)) return showErr(`Write a short ${isEditMode() ? 'instruction' : 'idea'} first, then expand it.`);
  if (!S.info.TextGenerateV2) return showErr('Expand needs a newer ComfyUI. Update it, then reload this page.');
  if (!expandEncoder()) return showErr(window.sutdio?.models
    ? 'Expand needs a text model (7.3 GB). Open Models in the sidebar and download "Expand text model".'
    : 'Expand needs a text model: put qwen3.5_9b_w4a8_gptq.safetensors (7.3 GB, from Comfy-Org/Qwen3.5 on Hugging Face) in models/text_encoders, then reload this page.');
  btn.disabled = true; $('span', btn).textContent = 'Expanding…';
  // Expand is a run of a local language model, so it goes in the AI-use record like an image run:
  // what it was given, what it wrote, and the graph that ran.
  const seed = randSeed(), t0 = Date.now(), asked = before.trim() || 'Describe this picture.', encoder = expandEncoder();
  let graph = null, id = null, text = '';
  const record = (status, error) => logRun({
    prompt_id: id, status, error: error || '', mode: 'expand', video_mode: null, prompt: asked, seed,
    settings: `expand · ${family} · for ${mode}`, model: encoder, loras: [], run_info: text,
    inputs: pictures.map(a => `source:${loaderName(a)}`), outputs: [], seconds: ((Date.now() - t0) / 1000).toFixed(1), graph,
  });
  try {
    graph = buildExpand(asked, pictures, seed, await expandInstructions());
    ({ prompt_id: id } = await post('prompt', { prompt: graph, client_id: CID }));
    try { text = await waitForText(id); }
    catch (e) { record('error', e.message); throw e; }
    if (!text) { record('error', 'no text'); throw new Error('ComfyUI returned no text'); }
    record('done');
    const now = sources(), samePictures = now.length === pictures.length && now.every((a, i) => a === pictures[i]);
    if (val('prompt') !== before || imageFamily() !== family || S.mode !== mode || !samePictures)
      return toast('warn', 'Prompt left as it is', 'You changed it, its pictures or the tab while it was being expanded.');
    setVal('prompt', text); S.expanded = { before, after: val('prompt') }; S.promptSource = 'expanded';
    persistForm(); refresh();
    const lost = missingWords(before, text);
    if (lost.length) toast('warn', 'Check the wording', `Missing from the expanded prompt: ${lost.map(w => `"${w}"`).join(', ')}`);
    else toast('ok', 'Prompt expanded', 'Read it through and change anything before you generate.');
  } catch (e) { showErr('Could not expand the prompt: ' + e.message); }
  finally { btn.disabled = false; $('span', btn).textContent = 'Expand'; }
}
function initMossPanels() {
  $('#expandBtn').onclick = expandPrompt;
  S.expandModel = load('expandModel', '');
  // On input, not change: the form's own input handler redraws this menu from S.expandModel before change fires.
  $('#expandModel').oninput = e => { S.expandModel = e.target.value; save('expandModel', S.expandModel); };
  $('#undoExpand').onclick = () => { setVal('prompt', S.expanded.before); S.expanded = null; S.promptSource = 'raw'; persistForm(); refresh(); };
  $('#layAdd').onclick = () => addBox();
  $('#layAddText').onclick = () => addBox({ kind: 'text', h: 15 });
  $('#layStage').addEventListener('pointerdown', layoutPointer);
}

/* ───────── graph builders ───────── */
function Graph() {
  let n = 0; const p = {};
  return { p, add(cls, inputs) { const k = String(++n); p[k] = { class_type: cls, inputs }; return k; } };
}
const L = (k, i = 0) => [k, i];

function buildImage(seed) {
  const m = S.mode, g = Graph();
  if (flux2Klein4B()) return buildFlux2KleinImage(g, seed);
  if (mossImage()) return buildMossImage(g, seed);
  if (officialImage()) return buildOfficialImage(g, seed);
  let models = g.add('H3StudioModels', { diffusion_model: val('model'), text_encoder: val('te'), video_vae: val('vae'), turbo_lora: 'None' });
  for (const l of S.loras) if (l.name !== 'None' && +l.strength !== 0)
    models = g.add('H3StudioLoRA', { models: L(models), lora_name: l.name, strength_model: +l.strength });
  const canvas = { aspect_ratio: val('aspect'), megapixels: +val('mp'), width: r32(+val('width')), height: r32(+val('height')) };
  let job;
  if (m === 't2i') job = g.add('H3StudioGenerate', { models: L(models), prompt: val('prompt'), ...canvas });
  else {
    const pics = m === 'i2i' ? S.lists.i2i : S.lists.multi;
    const inputs = { models: L(models), image: L(g.add('LoadImage', { image: loaderName(pics[0]) })), instruction: val('prompt'), ...canvas };
    pics.slice(1).forEach((a, i) => { inputs[`references.reference_image_${i + 2}`] = L(g.add('LoadImage', { image: loaderName(a) })); });
    job = g.add('H3StudioEdit', inputs);
  }
  const r = g.add('H3StudioRender', { image_job: L(job), steps: +val('steps'), seed, sampler_name: val('sampler'), scheduler: val('scheduler') });
  g.add('SaveImage', { images: L(r), filename_prefix: val('prefix') });
  g.add('PreviewAny', { source: L(r, 1) });
  return g.p;
}

/* Official standalone MiniMax-H3-Image checkpoint: core nodes, CFG 1, no video VAE. */
function buildOfficialImage(g, seed) {
  const m = S.mode;
  let model = g.add('UNETLoader', { unet_name: val('model'), weight_dtype: 'default' });
  for (const l of S.loras) if (l.name !== 'None' && +l.strength !== 0)
    model = g.add('LoraLoaderModelOnly', { model: L(model), lora_name: l.name, strength_model: +l.strength });
  const clip = g.add('CLIPLoader', { clip_name: val('te'), type: 'minimax', device: 'default' });
  const vae = g.add('VAELoader', { vae_name: val('vae') });
  const c = imgCanvas() || [r32(Math.sqrt(+val('mp') * MB)), r32(Math.sqrt(+val('mp') * MB))];
  const inputs = { clip: L(clip), vae: L(vae), prompt: val('prompt'), width: c[0], height: c[1] };
  if (m !== 't2i') {
    const pics = m === 'i2i' ? S.lists.i2i : S.lists.multi;
    pics.forEach((a, i) => { inputs[`images.image_${i + 1}`] = L(g.add('LoadImage', { image: loaderName(a) })); });
  }
  const cond = g.add('MiniMaxH3ImageConditioning', inputs);
  const neg = g.add('ConditioningZeroOut', { conditioning: L(cond, 0) });
  const ksam = opts('KSampler', 'sampler_name');
  const ks = g.add('KSampler', {
    model: L(model), positive: L(cond, 0), negative: L(neg), latent_image: L(cond, 1),
    seed, steps: +val('steps'), cfg: 1,
    sampler_name: ksam.includes(val('sampler')) ? val('sampler') : 'euler',
    scheduler: 'simple', denoise: 1,
  });
  const dec = g.add('VAEDecodeTiled', { samples: L(ks), vae: L(vae), tile_size: 1024, overlap: 64, temporal_size: 64, temporal_overlap: 8 });
  g.add('SaveImage', { images: L(dec), filename_prefix: val('prefix') });
  return g.p;
}

/* FLUX.2 Klein 4B, following ComfyUI's official text-to-image and image-edit templates.
   Distilled uses CFG 1 and four steps; the base variant uses CFG 5 and twenty steps.
   Edits attach each picture to both conditionings as a reference latent, in order, so
   "image 1" in the prompt is the first picture. */
function buildFlux2KleinImage(g, seed) {
  let model = g.add('UNETLoader', { unet_name: val('model'), weight_dtype: 'default' });
  for (const l of S.loras) if (l.name !== 'None' && +l.strength !== 0)
    model = g.add('LoraLoaderModelOnly', { model: L(model), lora_name: l.name, strength_model: +l.strength });
  const clip = g.add('CLIPLoader', { clip_name: val('te'), type: 'flux2', device: 'default' });
  const vae = g.add('VAELoader', { vae_name: val('vae') });
  const c = imgCanvas() || [r32(Math.sqrt(+val('mp') * MB)), r32(Math.sqrt(+val('mp') * MB))];
  let positive = g.add('CLIPTextEncode', { clip: L(clip), text: val('prompt') });
  let negative = flux2Distilled()
    ? g.add('ConditioningZeroOut', { conditioning: L(positive) })
    : g.add('CLIPTextEncode', { clip: L(clip), text: '' });
  const pics = S.mode === 't2i' ? [] : S.mode === 'i2i' ? S.lists.i2i : S.lists.multi;
  for (const a of pics) {
    // 1 MP per reference, as in the templates. Steps of 32 match imgCanvas(), so a 1 MP edit
    // that keeps the source shape lines up with its reference pixel for pixel.
    const scaled = g.add('ImageScaleToTotalPixels', {
      image: L(g.add('LoadImage', { image: loaderName(a) })), upscale_method: 'lanczos', megapixels: 1, resolution_steps: 32,
    });
    const ref = g.add('VAEEncode', { pixels: L(scaled), vae: L(vae) });
    positive = g.add('ReferenceLatent', { conditioning: L(positive), latent: L(ref) });
    negative = g.add('ReferenceLatent', { conditioning: L(negative), latent: L(ref) });
  }
  const guider = g.add('CFGGuider', {
    model: L(model), positive: L(positive), negative: L(negative), cfg: flux2Distilled() ? 1 : 5,
  });
  const latent = g.add('EmptyFlux2LatentImage', { width: c[0], height: c[1], batch_size: 1 });
  const noise = g.add('RandomNoise', { noise_seed: seed });
  const samplers = opts('KSamplerSelect', 'sampler_name');
  const sampler = g.add('KSamplerSelect', { sampler_name: samplers.includes(val('sampler')) ? val('sampler') : 'euler' });
  const sigmas = g.add('Flux2Scheduler', { steps: +val('steps'), width: c[0], height: c[1] });
  const sampled = g.add('SamplerCustomAdvanced', {
    noise: L(noise), guider: L(guider), sampler: L(sampler), sigmas: L(sigmas), latent_image: L(latent),
  });
  const decoded = g.add('VAEDecode', { samples: L(sampled), vae: L(vae) });
  g.add('SaveImage', { images: L(decoded), filename_prefix: val('prefix') });
  return g.p;
}

/* MOSS-Image, following ComfyUI's official templates. Text to Image takes a caption or a layout
   (boxes compiled to JSON), and can follow a picture's shape or a colour-region map through the
   control adapter. Edits load the edit adapter and encode the pictures with the instruction. */
const mossAdapter = task => opts('LoraLoaderModelOnly', 'lora_name').find(n => MOSS_ADAPTERS[task].test(n));
const mogeModel = () => {
  const files = opts('LoadMoGeModel', 'model_name');
  return files.find(n => /moge_3/i.test(n)) || files.find(n => /moge/i.test(n));
};
/* The same JSON as ComfyUI's "MOSS-Image Layout Prompt" node: boxes are [top, left, bottom, right]
   in pixels, measured from the centre of the canvas. Stored boxes are percentages of it. */
function mossLayoutPrompt(caption, boxes, w, h) {
  const edge = (round, percent, size) => round(+(percent * size / 100).toFixed(6)) - size / 2;
  const items = boxes.map(b => ({
    label: b.kind, caption: b.desc.trim() || 'Clearly legible lettering.',
    ...(b.kind === 'text' ? { text: b.text.trim() } : {}),
    bbox: [edge(Math.floor, b.y, h), edge(Math.floor, b.x, w), edge(Math.ceil, b.y + b.h, h), edge(Math.ceil, b.x + b.w, w)],
  }));
  return JSON.stringify({ summary: { caption: caption.trim() }, items, bbox_coord_space: 'abs_centralized', bbox_format: 'yxyx' });
}
function buildMossImage(g, seed) {
  const task = mossTask(), control = task === 'control' ? mossControl() : null;
  const load = a => L(g.add('LoadImage', { image: loaderName(a) }));
  let model = g.add('UNETLoader', { unet_name: val('model'), weight_dtype: 'default' });
  if (task !== 't2i') model = g.add('LoraLoaderModelOnly', { model: L(model), lora_name: mossAdapter(task), strength_model: 1 });
  for (const l of S.loras) if (l.name !== 'None' && +l.strength !== 0)
    model = g.add('LoraLoaderModelOnly', { model: L(model), lora_name: l.name, strength_model: +l.strength });
  if (control) {
    model = g.add('TemporalScoreRescaling', { model: L(model), tsr_k: 0.95, tsr_sigma: 1 });
    model = g.add('ModelSamplingAuraFlow', { model: L(model), shift: 5 });
  }
  const [layer, until] = MOSS_TASKS[task].slg;
  if (val('mossSlg')) model = g.add('SkipLayerGuidanceDiTSimple', {
    model: L(model), double_layers: '', single_layers: layer, start_percent: 0, end_percent: until });
  const clip = g.add('CLIPLoader', { clip_name: val('te'), type: 'moss_image', device: 'default' });
  const vae = g.add('VAELoader', { vae_name: val('vae') });
  const c = imgCanvas() || [r32(Math.sqrt(+val('mp') * MB)), r32(Math.sqrt(+val('mp') * MB))];
  const fit = (image, crop) => L(g.add('ImageScale', { image, upscale_method: 'lanczos', width: c[0], height: c[1], crop }));
  let positive, negative;
  if (task === 'edit') {
    // Picture 1 enters at the size of the result, so the edit lines up with it. Other
    // pictures, and a result in a different shape, use the 1 MP of the official template.
    const refs = {};
    S.lists[S.mode].forEach((a, i) => {
      refs[`images.image_${i}`] = i === 0 && val('aspect') === 'source image' && imgCanvas() ? fit(load(a), 'disabled')
        : L(g.add('ImageScaleToTotalPixels', { image: load(a), upscale_method: 'lanczos', megapixels: 1, resolution_steps: 32 }));
    });
    const encode = prompt => L(g.add('TextEncodeMOSSImageEdit', {
      clip: L(clip), vae: L(vae), prompt, edit_format: 'Moss-Image-Edit', image_strength: 1, ...refs }));
    positive = encode(val('prompt')); negative = encode(val('mossNeg'));
  } else {
    const encode = text => L(g.add('CLIPTextEncode', { clip: L(clip), text }));
    positive = encode(S.layout.length ? mossLayoutPrompt(val('prompt'), S.layout, ...c) : val('prompt'));
    negative = encode(val('mossNeg'));
  }
  if (control) {
    const inputs = { positive, negative, vae: L(vae), strength: +val('ctlStrength'), start_percent: 0, end_percent: +val('ctlEnd') };
    if (control.picture) {
      let map = fit(load(control.picture), 'center');
      if (control.kind !== 'map') {
        const geometry = g.add('MoGeInference', { moge_model: L(g.add('LoadMoGeModel', { model_name: mogeModel() })), image: map,
          resolution_level: 9, fov_x_degrees: 0, batch_size: 4, force_projection: true, apply_mask: true, refine_steps: 3 });
        map = L(g.add('MoGeRender', { moge_geometry: L(geometry), output: control.kind === 'outline' ? 'mask' : 'depth' }));
      }
      inputs.depth_map = map;
    }
    if (control.regions) inputs.color_map = fit(load(control.regions), 'center');
    const cond = g.add('MOSSImageControl', inputs);
    positive = L(cond, 0); negative = L(cond, 1);
  }
  const latent = L(g.add('EmptyFlux2LatentImage', { width: c[0], height: c[1], batch_size: 1 }));
  const sampled = g.add('KSampler', {
    model: L(model), positive, negative, latent_image: latent, seed, steps: +val('steps'), cfg: +val('mossCfg'),
    sampler_name: val('sampler'), scheduler: val('scheduler'), denoise: 1,
  });
  g.add('SaveImage', { images: L(g.add('VAEDecode', { samples: L(sampled), vae: L(vae) })), filename_prefix: val('prefix') });
  return g.p;
}
function mossErrors() {
  const errs = [], task = mossTask(), control = task === 'control' ? mossControl() : null;
  const needs = { edit: ['TextEncodeMOSSImageEdit'], control: ['MOSSImageControl'], t2i: [] }[task];
  if (!val('te')) errs.push('No MOSS-Image text encoder (qwen3.5_9b) found in ComfyUI.');
  if (!val('vae')) errs.push('No FLUX.2 VAE found in ComfyUI. MOSS-Image uses it too.');
  if (needs.some(n => !S.info[n])) errs.push('This ComfyUI is too old for this MOSS-Image feature. Update it to 0.43 or newer.');
  else if (task === 'edit' && !mossAdapter('edit'))
    errs.push('Editing with MOSS-Image needs its edit LoRA: put moss_image_edit_lora_rank_64_bf16.safetensors in models/loras.');
  else if (control && !mossAdapter('control'))
    errs.push('Following a picture needs the control LoRA: put moss_image_color_depth_control.safetensors in models/loras.');
  if (control?.picture && control.kind !== 'map' && !mogeModel())
    errs.push('Reading a picture’s outline or depth needs MoGe: put moge_3_vitl_fp16.safetensors in models/geometry_estimation.');
  if (S.mode === 't2i') S.layout.forEach((b, i) => {
    if (b.kind === 'text' ? !b.text.trim() : !b.desc.trim())
      errs.push(`Layout box ${i + 1} is empty. ${b.kind === 'text' ? 'Add its words' : 'Say what goes there'}, or remove it.`);
  });
  return errs;
}

/* H3 takes every reference clip as 24 fps without looking, so a 30 fps clip would play slow against its
   own sound. ComfyUI has no node that only changes the rate, but Concatenate Video brings every clip to
   the rate of the first: put one frame at 24 fps in front, then drop it. That frame is encoded on the
   way, and 4:4:4 lets it have an odd width or height, as GIFs often do. A clip already at 24 fps skips
   all this, because the switch runs only the side it picks.
   Before 0.46, Concatenate Video stops with an error when the rates differ. The node looks the same in
   both, so check() goes by ComfyUI's version. */
const comfyBefore = (major, minor) => {
  const v = /^v?(\d+)\.(\d+)/.exec(S.comfy);
  return Boolean(v) && (+v[1] - major || +v[2] - minor) < 0;
};
function refFrames(g, video, comps) {
  const lead = g.add('CreateVideo', { images: L(g.add('ImageFromBatch', { image: L(comps, 0), batch_index: 0, length: 1 })), fps: 24, chroma_subsampling: '444' });
  const joined = g.add('ConcatenateVideo', { 'videos.video0': L(lead), 'videos.video1': L(video), codec: 'auto', complete_audio: L(comps, 1) });
  const at24 = g.add('ImageFromBatch', { image: L(g.add('GetVideoComponents', { video: L(joined) })), batch_index: 1, length: 4096 });
  const is24 = g.add('ComfyMathExpression', { expression: 'abs(a - 24) < 0.1', 'values.a': L(comps, 2) });
  return L(g.add('ComfySwitchNode', { switch: L(is24, 2), on_true: L(comps, 0), on_false: L(at24) }));
}
function buildVideo(seed) {
  const g = Graph(), vm = radio('vmode'), name = val('model');
  const W = r32(+val('vWidth')), H = r32(+val('vHeight')), length = frameCount(+val('vSec'));
  let model = /\.gguf$/i.test(name) ? g.add('UnetLoaderGGUF', { unet_name: name })
    : g.add('UNETLoader', { unet_name: name, weight_dtype: val('dtype') || 'default' });
  for (const l of S.loras) if (l.name !== 'None' && +l.strength !== 0)
    model = g.add('LoraLoaderModelOnly', { model: L(model), lora_name: l.name, strength_model: +l.strength });
  if (val('shiftOn')) model = g.add('MiniMaxH3SigmaShift', { model: L(model), shift_video: +val('shiftV'), shift_audio: +val('shiftA') });
  const clip = g.add('CLIPLoader', { clip_name: val('te'), type: 'minimax', device: 'default' });
  const vae = g.add('VAELoader', { vae_name: val('vae') });
  const avae = g.add('VAELoader', { vae_name: val('avae') });
  const img = a => L(g.add('LoadImage', { image: loaderName(a) }));
  let cond;
  if (vm === 'ref') {
    const inputs = { clip: L(clip), vae: L(vae), audio_vae: L(avae), prompt: val('prompt'), width: W, height: H, length, ref_image_size: val('refSize') };
    S.lists.refImg.forEach((a, i) => { inputs[`ref_images.ref_image_${i}`] = img(a); });
    S.lists.refVid.forEach((a, i) => {
      const video = g.add('LoadVideo', { file: loaderName(a) }), comps = g.add('GetVideoComponents', { video: L(video) });
      inputs[`ref_videos.ref_video_${i}`] = refFrames(g, video, comps);
      if (val('refVidAudio')) inputs[`ref_video_audios.ref_video_audio_${i}`] = L(comps, 1);
    });
    S.lists.refAud.forEach((a, i) => { inputs[`ref_audios.ref_audio_${i}`] = L(g.add('LoadAudio', { audio: loaderName(a) })); });
    cond = g.add('MiniMaxH3ReferenceToVideo', inputs);
  } else {
    const inputs = { clip: L(clip), vae: L(vae), prompt: val('prompt'), width: W, height: H, length };
    if ((vm === 'first' || vm === 'firstlast') && S.lists.first[0]) inputs.first_frame = img(S.lists.first[0]);
    if (vm === 'firstlast' && S.lists.last[0]) inputs.last_frame = img(S.lists.last[0]);
    cond = g.add('MiniMaxH3ImageToVideo', inputs);
  }
  let positive = L(cond, 0);
  const latent = L(cond, 1);
  for (const gd of S.guides) {
    if (!gd.asset) continue;
    const inputs = { positive, vae: L(vae), audio_vae: L(avae), latent, frame_idx: +gd.frame };
    if (gd.kind === 'audio') inputs.audio = L(g.add('LoadAudio', { audio: loaderName(gd.asset) }));
    else inputs.image = img(gd.asset);
    positive = L(g.add('MiniMaxH3AddGuide', inputs));
  }
  const sca = g.add('SamplerCustomAdvanced', {
    noise: L(g.add('RandomNoise', { noise_seed: seed })),
    guider: L(g.add('BasicGuider', { model: L(model), conditioning: positive })),
    sampler: L(g.add('KSamplerSelect', { sampler_name: val('sampler') })),
    sigmas: L(g.add('BasicScheduler', { model: L(model), scheduler: val('scheduler'), steps: +val('steps'), denoise: 1 })),
    latent_image: latent,
  });
  const frames = g.add('VAEDecode', { samples: L(sca), vae: L(vae) });
  const cv = { images: L(frames), fps: +val('vFps'), bit_depth: val('vBits') === 'auto' ? 'auto' : +val('vBits'), color_space: val('vColor') };
  if (val('vAudio')) cv.audio = L(g.add('VAEDecodeAudio', { samples: L(sca), vae: L(avae) }));
  const sv = { video: L(g.add('CreateVideo', cv)), filename_prefix: val('prefix'), format: val('vFormat'), 'format.codec': val('vCodec') };
  if (val('vCodec') === 'h264' && val('vCrf') !== '') {
    sv['format.codec.encoding'] = 're-encode';
    sv['format.codec.encoding.crf'] = +val('vCrf');
  }
  g.add('SaveVideo', sv);
  return g.p;
}
const build = seed => (S.mode === 'video' ? buildVideo(seed) : buildImage(seed));

const noVideoModel = vm => {
  const ref = vm === 'ref';
  return (ref ? 'References needs its own H3 video model.' : 'This video type needs the H3 video model for text and frames.')
    + (window.sutdio?.models ? ` Open Models in the sidebar and download "MiniMax H3 Video${ref ? ', References' : ''} (w6a8)".`
      : ` Put minimax_h3_${ref ? 'ref2va' : 'fl2va'}_pruned_w6a8.safetensors (16 GB, from Comfy-Org/MiniMax-H3 on Hugging Face) in models/diffusion_models, then reload this page.`);
};
function check() {
  const m = S.mode, vm = radio('vmode'), errs = [];
  if (!val('prompt').trim()) errs.push('Write a prompt.');
  if (!val('model')) errs.push(m === 'video' ? noVideoModel(vm) : 'No supported diffusion model found in ComfyUI.');
  if (m !== 'video' && modelContradictsProfile())
    errs.push(`The selected checkpoint is not ${PROFILE_LABELS[explicitProfile()]}. Choose its file under Models & LoRAs, or pick another model.`);
  if (m === 'i2i' && !S.lists.i2i.length) errs.push('Add the source image.');
  if (m === 'multi' && !S.lists.multi.length) errs.push('Add at least Picture 1.');
  if (m === 'multi' && compactImage() && S.lists.multi.length > COMPACT_MAX_PICTURES)
    errs.push(`${PROFILE_LABELS[modelProfile()]} takes up to ${COMPACT_MAX_PICTURES} pictures. Remove ${S.lists.multi.length - COMPACT_MAX_PICTURES} to continue.`);
  if (mossImage()) errs.push(...mossErrors());
  if (m !== 'video' && flux2Klein4B()) {
    if (/\.gguf$/i.test(val('model'))) errs.push('FLUX.2 Klein 4B uses UNETLoader, not GGUF checkpoints.');
    if (!val('te')) errs.push('No FLUX.2 Klein text encoder found in ComfyUI.');
    if (!val('vae')) errs.push('No FLUX.2 VAE found in ComfyUI.');
  }
  if (m !== 'video' && officialImage() && !val('vae')) errs.push('No MiniMax H3 image VAE found.');
  if (m === 'video') {
    if ((vm === 'first' || vm === 'firstlast') && !S.lists.first.length) errs.push('Add the first frame.');
    if (vm === 'firstlast' && !S.lists.last.length) errs.push('Add the last frame.');
    if (vm === 'ref' && S.lists.refVid.length && (!S.info.ConcatenateVideo || comfyBefore(0, 46)))
      errs.push('Reference videos need ComfyUI 0.46 or newer. Update it, then reload this page.');
    if (!val('avae')) errs.push('No MiniMax H3 audio VAE found.');
    if (S.guides.some(gd => !gd.asset)) errs.push('A keyframe guide has no file; add one or remove the guide.');
  }
  return errs;
}

/* ───────── toasts & dialogs ───────── */
const T_IC = { info: 'info', ok: 'check', warn: 'warn', error: 'warn' };
function toast(kind, title, detail) {
  const host = $('#toasts'); if (!host) return;
  while (host.children.length >= 4) host.firstChild.remove();
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  if (kind === 'error') t.setAttribute('role', 'alert');
  t.innerHTML = `<span class="t-ic">${icon(T_IC[kind] || 'info')}</span><b class="t-title">${esc(title)}</b>`
    + `<button type="button" class="t-x" aria-label="Dismiss">${icon('x')}</button>`
    + (detail ? `<span class="t-msg">${esc(detail)}</span>` : '');
  const ms = kind === 'error' || kind === 'warn' ? 10000 : 5000;
  let timer = setTimeout(kill, ms);
  function kill() { t.classList.remove('in'); t.classList.add('out'); setTimeout(() => t.remove(), 220); }
  t.onmouseenter = () => clearTimeout(timer);
  t.onmouseleave = () => { timer = setTimeout(kill, 900); };
  $('.t-x', t).onclick = () => { clearTimeout(timer); kill(); };
  host.append(t);
  requestAnimationFrame(() => t.classList.add('in'));
}
let confirmResolve = null;
function confirmDialog(title, detail, { okLabel = 'OK', danger = true } = {}) {
  return new Promise(res => {
    confirmResolve = res;
    modal(`<div class="dlg"><b>${esc(title)}</b><p class="muted">${esc(detail || '')}</p>
      <div class="dlg-acts"><button type="button" class="ghost" id="cfNo">Cancel</button>
      <button type="button" class="${danger ? 'dang' : 'primary'}" id="cfYes">${esc(okLabel)}</button></div></div>`);
    $('#cfNo').onclick = () => closeConfirm(false);
    $('#cfYes').onclick = () => closeConfirm(true);
    $('#cfYes').focus();
  });
}
function closeConfirm(v) { const r = confirmResolve; confirmResolve = null; hideModal(); if (r) r(v); }
function hideModal() { if (LB) return lbClose(); $('#modal').classList.add('hidden'); restoreFocus(); }

/* ───────── theme (system → light → dark) ───────── */
const THEME_IC = { system: 'monitor', light: 'sun', dark: 'moon' };
function applyTheme(t) {
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  const btn = $('#themeBtn');
  if (btn) { btn.innerHTML = icon(THEME_IC[t]); btn.title = `Theme: ${t} (click to switch)`; }
}
const storedTheme = () => { const t = load('theme', 'system'); return typeof t === 'string' && Object.hasOwn(THEME_IC, t) ? t : 'system'; };
function cycleTheme() {
  const next = { system: 'light', light: 'dark', dark: 'system' }[storedTheme()];
  save('theme', next); applyTheme(next);
}

/* ───────── collapsible bands ───────── */
function initBands() {
  const saved = load('bands', {});
  $$('details[data-band]').forEach(d => {
    d.open = saved[d.dataset.band] ?? d.hasAttribute('open');
    d.addEventListener('toggle', () => { const b = load('bands', {}); b[d.dataset.band] = d.open; save('bands', b); });
  });
}
const BAND_SUM = {
  follow: () => { const c = mossControl(); return [c?.picture && CTL_LABEL[c.kind], c?.regions && 'colour regions'].filter(Boolean).join(' + ') || (S.lists.control[0] ? 'for Expand only' : ''); },
  layout: () => S.layout.length ? `${S.layout.length} box${S.layout.length > 1 ? 'es' : ''}` : '',
  canvas: () => { const c = imgCanvas(); return c ? `${c[0]} × ${c[1]}` : 'from Picture 1'; },
  vcanvas: () => `${r32(+val('vWidth'))} × ${r32(+val('vHeight'))} · ${val('vSec')} s`,
  guides: () => S.guides.length ? `${S.guides.length}` : '',
  sampling: () => {
    const parts = [`${val('steps')} steps`, `${val('sampler') || '—'}/${val('scheduler') || '—'}`,
      `seed ${val('seed')}`, `×${val('batch') || 1}`];
    if (S.mode !== 'video' && val('aspect') !== 'custom pixels') parts.splice(1, 0, `${val('mp')} MP`);
    return parts.join(' · ');
  },
  models: () => {
    const l = S.loras.filter(x => x.name !== 'None' && +x.strength).length;
    return [short(val('model')), val('te') ? 'TE ' + short(val('te'), 14) : '', l ? `${l} LoRA` : ''].filter(Boolean).join(' · ') || 'no model loaded';
  },
  output: () => S.mode === 'video'
    ? `${val('prefix')} · ${val('vFormat')}/${val('vCodec')}${val('vAudio') ? '' : ' · silent'}`
    : val('prefix'),
};
function syncBandSummaries() {
  $$('details[data-band] .sum').forEach(el => {
    const fn = BAND_SUM[el.closest('details').dataset.band];
    if (fn) { try { el.textContent = fn(); } catch { el.textContent = ''; } }
  });
}

/* ───────── queue & runs ───────── */
function showErr(msg) {
  const e = $('#err');
  if (!msg) { e.classList.add('hidden'); e.innerHTML = ''; return; }
  const m = String(msg), first = m.split('\n')[0];
  e.innerHTML = `<div class="err-h">${icon('warn')}<span>${esc(first)}</span>`
    + `<button type="button" class="err-x" aria-label="Dismiss error">${icon('x')}</button></div>`
    + (m.includes('\n') || m.length > first.length ? `<pre>${esc(m)}</pre>` : '');
  e.classList.remove('hidden');
  toast('error', first.length > 60 ? first.slice(0, 57) + '…' : first, m.includes('\n') ? m.split('\n').slice(1).join('\n') : '');
}
function formatNodeErrors(body, graph) {
  const lines = [body.error?.message || body.error || 'Prompt rejected'];
  for (const [id, ne] of Object.entries(body.node_errors || {}))
    for (const er of ne.errors || []) lines.push(`• ${graph?.[id]?.class_type || ne.class_type || id}: ${er.message}${er.details ? ', ' + er.details : ''}`);
  return lines.join('\n');
}
function summary() {
  const m = S.mode;
  if (m === 'video') return `${radio('vmode')} · ${r32(+val('vWidth'))}×${r32(+val('vHeight'))} · ${frameCount(+val('vSec'))}f · ${val('steps')} steps · ${val('sampler')}/${val('scheduler')}`;
  const c = imgCanvas();
  const extra = mossImage() ? [`CFG ${val('mossCfg')}`, ...(m === 't2i' ? [BAND_SUM.layout(), mossControl() && 'follows ' + BAND_SUM.follow()] : [])].filter(Boolean) : [];
  return [`${c ? c[0] + '×' + c[1] : 'source'} · ${val('steps')} steps · ${val('sampler')}/${val('scheduler')}`, ...extra].join(' · ');
}
async function generate() {
  showErr('');
  const errs = check();
  if (errs.length) return showErr(errs.join('\n'));
  persistForm();
  const n = Math.max(1, +val('batch') || 1), base = +val('seed') || 0, btn = $('#go');
  btn.disabled = true; S.sending++;
  try {
    for (let i = 0; i < n; i++) {
      const seed = val('seedMode') === 'random' && i > 0 ? randSeed() : base + i;
      const graph = build(seed);
      let res;
      try { res = await post('prompt', { prompt: graph, client_id: CID }); }
      catch (e) { showErr(e.body ? formatNodeErrors(e.body, graph) : e.message); break; }
      const run = {
        id: res.prompt_id, mode: S.mode, vmode: S.mode === 'video' ? radio('vmode') : null, seed, prompt: val('prompt'),
        promptSource: S.promptSource || 'raw',
        summary: summary(), loras: S.loras.filter(l => l.name !== 'None' && +l.strength).map(l => `${l.name} @${l.strength}`),
        model: val('model'), status: 'queued', outputs: [], info: '', t0: Date.now(), graph,
        restore: { mode: S.mode, follows: S.mode === 't2i' && mossImage() && !!mossControl(), form: snap(), lists: JSON.parse(JSON.stringify(S.lists)), guides: JSON.parse(JSON.stringify(S.guides)) },
      };
      S.runs.unshift(run); S.byId[run.id] = run;
      S.early.filter(m => m.data.prompt_id === run.id).forEach(onComfy);
    }
  } finally { btn.disabled = false; if (!--S.sending) S.early = []; }
  const sm = val('seedMode');
  if (sm === 'increment') setVal('seed', base + n);
  else if (sm === 'random') setVal('seed', randSeed());
  persistForm(); saveRuns(); renderGallery();
}
function saveRuns() { save('runs', S.runs.slice(0, 200).map(r => ({ ...r, graph: undefined }))); }

const isOpen = r => r.status === 'queued' || r.status === 'running';
function started(run, node = null) {
  if (!run || !isOpen(run) || S.active === run.id) return;
  run.status = 'running'; run.tStart ||= Date.now(); S.active = run.id; S.node = node; S.prog = null;
  saveRuns(); renderGallery(); setRunbar();
}
function finish(run, status, error, t1 = Date.now()) {   // t1 is null when nobody knows when it ended
  if (!run || !isOpen(run)) return;
  const logged = load('runs', []).some(r => r?.id === run.id && !isOpen(r));   // by another tab that also has this run
  run.status = status; run.error = error || ''; run.t1 = t1;
  if (S.active === run.id) S.active = null;
  if (status === 'error') toast('error', `${run.mode === 'video' ? 'Video' : 'Image'} run failed (seed ${run.seed})`, run.error);
  else toast('ok', `${run.mode === 'video' ? 'Video' : 'Image'} ready`, `seed ${run.seed} · ${run.summary}`);
  if (!logged) logRun({
    prompt_id: run.id, status, error: run.error, mode: run.mode, video_mode: run.vmode, prompt: run.prompt, seed: run.seed,
    prompt_source: run.promptSource || 'raw',
    settings: run.summary, model: run.model, loras: run.loras, run_info: run.info,
    inputs: inputsOf(run.restore), outputs: run.outputs.map(o => loaderName(o).replace(/ \[output\]$/, '')),
    seconds: t1 && ((t1 - run.t0) / 1000).toFixed(1), graph: run.graph,
  });
  saveRuns(); renderGallery(); setRunbar();
}
// The AI-use record (docs/runs-log.md). Fire and forget: the server owns the file.
function logRun(rec) {
  fetch('/api/log', authed({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec) })).catch(() => {});
}
function inputsOf(r) {
  if (!r) return [];
  const pick = { i2i: ['i2i'], multi: ['multi'], t2i: r.follows ? ['control', 'regions'] : [] }[r.mode]
    ?? { t2v: [], first: ['first'], firstlast: ['first', 'last'], ref: ['refImg', 'refVid', 'refAud'] }[r.form.v['radio:vmode']] ?? [];
  const out = pick.flatMap(k => (r.lists[k] || []).map(a => `${k}:${loaderName(a)}`));
  if (r.mode === 'video') r.guides.forEach(g => g.asset && out.push(`guide@${g.frame}:${loaderName(g.asset)}`));
  return out;
}
function collect(run, output) {
  for (const it of output?.images || []) {
    if (!run.outputs.some(o => o.filename === it.filename && o.subfolder === it.subfolder))
      run.outputs.push({ ...it, kind: kindOf(it.filename) });
  }
  if (output?.text) run.info = [].concat(output.text).join('\n');
}

/* websocket */
function connectWS() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/comfy/ws?clientId=${CID}&token=${encodeURIComponent(TOKEN)}`);
  ws.binaryType = 'arraybuffer';
  S.ws = ws;
  ws.onmessage = e => {
    if (typeof e.data !== 'string') return livePreview(e.data);
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    onComfy(msg);
  };
  ws.onclose = () => { S.ws = null; setTimeout(connectWS, 2000); };
}
function onComfy(msg) {
  const d = msg.data || {}, run = S.byId[d.prompt_id];
  // ComfyUI can start a run, or finish a cached one, before its answer to /prompt reaches the page.
  // Those messages wait here until generate() has added the run.
  if (d.prompt_id && !run && S.sending) { S.early.push(msg); return; }
  switch (msg.type) {
    case 'status': $('#queueInfo').textContent = `queue: ${d.status?.exec_info?.queue_remaining ?? 0}`; break;
    case 'execution_start': started(run); break;
    case 'executing': if (run && d.node) { S.node = run.graph?.[d.node]?.class_type || d.node; S.prog = null; setRunbar(); } break;
    case 'progress': if (run) { S.prog = [d.value, d.max]; setRunbar(); } break;
    case 'executed': if (run) { collect(run, d.output); renderGallery(); } break;
    case 'execution_success': finish(run, 'done'); break;
    case 'execution_error': finish(run, 'error', `${d.node_type || ''}: ${d.exception_message || 'error'}`.trim()); break;
    case 'execution_interrupted': finish(run, 'error', 'Interrupted'); break;
  }
}
function livePreview(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0) !== 1) return;
  const type = dv.getUint32(4) === 2 ? 'image/png' : 'image/jpeg';
  const url = URL.createObjectURL(new Blob([buf.slice(8)], { type }));
  const old = S.liveUrl; S.liveUrl = url;
  const th = $('.card.run .thumb.pending');
  if (th) {
    let im = $('img.live', th);
    if (!im) { im = document.createElement('img'); im.className = 'live'; im.alt = 'Live preview'; th.prepend(im); }
    im.src = url;
  }
  if (old) URL.revokeObjectURL(old);
}
// Catches what the websocket cannot tell this page: how a run went on after a reload, a dropped
// connection or a ComfyUI restart. ComfyUI moves a run from its queue to its history in one step,
// so asking in that order never misses one, and a run in neither place is gone.
async function pollPending() {
  const open = S.runs.filter(isOpen);
  if (!open.length) return;
  try {
    const q = await api('queue'), has = (list, run) => list.some(x => x[1] === run.id);
    for (const run of open) {
      if (has(q.queue_running, run)) { started(run, 'working…'); continue; }
      if (has(q.queue_pending, run)) continue;
      const h = (await api('history/' + run.id))[run.id];
      if (!h) { finish(run, 'error', 'ComfyUI no longer has this run. It was restarted or its queue was cleared.', null); continue; }
      Object.values(h.outputs || {}).forEach(o => collect(run, o));
      if (h.status?.completed || h.status?.status_str === 'success') finish(run, 'done');
      else if (h.status?.status_str === 'error') {
        const m = (h.status.messages || []).find(x => x[0] === 'execution_error');
        finish(run, 'error', m ? `${m[1].node_type}: ${m[1].exception_message}` : 'Interrupted');
      }
    }
  } catch { /* offline */ }
}
function runStatus() {
  const run = S.byId[S.active];
  if (!run || run.status !== 'running') return null;
  const el = (Date.now() - (run.tStart || run.t0)) / 1000;
  const pct = S.prog && S.prog[1] ? Math.min(100, 100 * S.prog[0] / S.prog[1]) : 0;
  let eta = '';
  if (S.prog && S.prog[0] > 0) {
    const r = S.prog[0] / S.prog[1];
    eta = `~${fmtS(el * (1 - r) / r)}`;
  }
  return { run, el, pct, eta };
}
function setRunbar() {
  const st = runStatus();
  const pending = S.runs.filter(r => r.status === 'queued').length;
  $('#runTitle').textContent = st ? `Generating ${st.run.mode === 'video' ? 'video' : 'image'} · seed ${st.run.seed}`
    : pending ? `${pending} waiting` : 'Ready';
  $('.runbar').classList.toggle('busy', !!st);
  $('.runbar').classList.toggle('idle', !st && !pending);
  $('#barFill').style.width = (st ? st.pct : 0) + '%';
  $('#runPct').textContent = st && st.pct ? `${Math.round(st.pct)}%` : '';
  $('#runNode').textContent = st ? (S.node || 'starting…') : '';
  $('#runTime').textContent = st ? fmtS(st.el) : '';
  $('#runEta').textContent = st ? (st.eta || 'eta —') : '';
  $('#conn').className = 'dot ' + (S.online ? (st ? 'busy' : 'on') : 'off');
  if (!st && S.liveUrl) { URL.revokeObjectURL(S.liveUrl); S.liveUrl = null; }
}

/* ───────── gallery: contact sheet + filter + multi-select ───────── */
const MODE_LBL = { t2i: 'Text to Image', i2i: 'Image to Image', multi: 'Multi-image', video: 'Video' };
function runMatches(r) {
  const outs = r.outputs || [];
  if (S.gFilter === 'images' && !outs.some(o => o.kind === 'image')) return false;
  if (S.gFilter === 'videos' && !outs.some(o => o.kind === 'video')) return false;
  if (S.gFilter === 'failed' && r.status !== 'error') return false;
  if (S.gQ) {
    const q = S.gQ.toLowerCase();
    if (!(String(r.seed).includes(q) || (r.prompt || '').toLowerCase().includes(q) || String(r.id).toLowerCase().includes(q))) return false;
  }
  return true;
}
const saveGFilter = () => save('galleryFilter', { f: S.gFilter, q: S.gQ });
const LIB_TITLE = { all: 'All Results', images: 'Images', videos: 'Videos', failed: 'Failed' };
function setGalleryFilter(f) {
  showModels(false);
  S.gFilter = f;
  $$('.gfilter .fbtn').forEach(b => { b.classList.toggle('on', b.dataset.filter === f); b.setAttribute('aria-pressed', b.dataset.filter === f); });
  $('#libTitle').textContent = LIB_TITLE[f];
  document.body.classList.remove('sb-open');
  saveGFilter(); renderGallery(); placeAllSegs();
}
function updateBulk() {
  const bar = $('#bulkBar'); if (!bar) return;
  bar.classList.toggle('hidden', !S.sel.size);
  $('#gallery').classList.toggle('selecting', S.sel.size > 0);
  $('#bulkN').textContent = S.sel.size;
}
// Thumbnails come from ComfyUI; while it is offline they fail, and the tile stays plain.
document.addEventListener('error', e => {
  if (e.target instanceof HTMLImageElement && e.target.closest('.card .thumb')) e.target.classList.add('broken');
}, true);
// True once ComfyUI has answered and lists no image model, in the desktop app, which can download one.
const needsModel = () => Boolean(window.sutdio?.models && S.info.UNETLoader)
  && ![...opts('UNETLoader', 'unet_name'), ...opts('UnetLoaderGGUF', 'unet_name')].some(isSupportedImageModelName);

/* ───────── Models page: the desktop app's model manager (desktop/wizard/library.js) ───────── */
let MV = null;   // the last view the shell sent
const modelsOpen = () => document.body.classList.contains('models-open');
const gb = b => `${(b / 1e9).toFixed(1)} GB`;   // decimal, as Hugging Face lists sizes
const FILE_STATE = { installed: 'on this computer', own: 'your own copy, never deleted', offline: 'link to a missing file',
                     different: 'another file has this name', missing: 'not downloaded' };

function showModels(on) {
  if (on === modelsOpen()) return;
  document.body.classList.toggle('models-open', on);
  $('#modelsView').classList.toggle('hidden', !on);
  $('#sbModels').classList.toggle('on', on); $('#sbModels').setAttribute('aria-current', on ? 'page' : 'false');
  if (!on) { placeAllSegs(); return; }
  document.body.classList.remove('sb-open', 'insp-open'); syncPaneToggles();
  $('#modelsTitle').focus();
  modelsDo('view');
}
async function modelsDo(action, id) {
  const v = await window.sutdio.models(action, id);
  if (v) { MV = v; renderModels(); }
}
const modelsPct = job => job.total ? Math.min(100, Math.floor(job.done / job.total * 100)) : 0;
const modelsProgress = job => `<div class="mprog" id="modelsProgress">
  <div class="bar" role="progressbar" aria-label="Download" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${modelsPct(job)}"><div style="width:${modelsPct(job)}%"></div></div>
  <div class="row between muted small"><span>${job.total ? `${gb(job.done)} of ${gb(job.total)}` : 'Starting…'}</span><span>${job.checking ? 'Checking the file…' : esc(job.file)}</span></div></div>`;
// The sidebar keeps the progress in sight while the student works elsewhere in the app.
const syncModelsCount = () => { $('#fc-models').textContent = MV?.job?.kind === 'download' ? `${modelsPct(MV.job)}%` : ''; };

function modelCard(s) {
  const busy = Boolean(MV.job) || MV.setupBusy, mine = MV.job?.id === s.id;
  const btn = (act, label, off, cls = '') => `<button type="button" class="${cls}" data-mact="${act}"${off ? ' disabled' : ''}>${esc(label)}</button>`;
  const notes = [];
  if (!s.complete && s.advice) notes.push(['warn', s.advice]);
  for (const b of s.blocked) notes.push(['warn', b.state === 'offline'
    ? `${b.name} is a link to a file that cannot be found. If it is on another drive, connect that drive.`
    : `A different file named ${b.name} is already in the models folder. Move or rename it to download this model.`]);
  if (!s.complete && !s.fits) notes.push(['bad', `Not enough free disk space: this needs ${gb(s.remaining)} plus 5 GB of room to work.`]);
  if (MV.error?.id === s.id) notes.push(['bad', MV.error.message]);
  let acts;
  if (mine) acts = MV.job.kind === 'download' ? `${modelsProgress(MV.job)}<div class="macts">${btn('cancel', 'Pause')}</div>` : '<p class="muted">Deleting…</p>';
  else acts = `<div class="macts">
    ${s.complete ? '' : btn('download', `Download ${s.remaining < s.bytes ? 'the missing ' : ''}${gb(s.remaining)}`, busy || !s.fits || s.blocked.length)}
    ${s.deletes.length ? btn('delete', `Delete${s.complete ? '' : ' leftovers'}, free ${gb(s.frees)}…`, busy) : ''}
    ${s.complete && !s.deletes.length ? `<span class="muted small">${s.files.some(f => f.usedBy.length)
      ? 'Other models on this computer use these files.' : 'These are your own files, so SUTDio does not delete them.'}</span>` : ''}
    ${btn('license', `License: ${s.license}`, false, 'plain small')}</div>`;
  return `<section class="mcard" data-set="${esc(s.id)}">
    <div class="row between"><h3>${esc(s.label)}</h3><span class="muted">${gb(s.bytes)}</span></div>
    <p>${esc(s.note)}</p>${notes.map(([c, t]) => `<p class="${c}"${c === 'bad' ? ' role="alert"' : ''}>${esc(t)}</p>`).join('')}${acts}
    <details><summary>${s.files.length} file${s.files.length > 1 ? 's' : ''}</summary><ul>${s.files.map(f =>
      `<li>${esc(f.name)}, ${gb(f.size)}: ${FILE_STATE[f.state]}${f.usedBy.length ? `, also used by ${esc(f.usedBy.join(' and '))}` : ''}</li>`).join('')}</ul></details></section>`;
}
function renderModels() {
  syncModelsCount();
  const head = $('#modelsHead'), list = $('#modelsList');
  if (!MV.dir) {
    head.innerHTML = `<p>SUTDio did not find a ComfyUI folder to keep models in. Run setup to install ComfyUI, or to point at the one you have.</p>
      <button type="button" class="accentbtn" data-mact="setup">Open setup</button>`;
    list.innerHTML = '';
    return;
  }
  const open = $$('details[open]', list).map(d => d.closest('[data-set]').dataset.set);
  const act = document.activeElement?.dataset.mact, set = document.activeElement?.closest('[data-set]')?.dataset.set;
  head.innerHTML = `<p>Download models from their official sources, or delete ones you no longer need.</p>
    <p class="muted small">${MV.hardware ? `${esc(MV.hardware)}. ` : ''}Folder: <code>${esc(MV.dir)}</code> <button type="button" class="plain small" data-mact="folder">Open folder</button></p>
    ${MV.setupBusy ? '<p class="warn">Setup is working. Wait for it to finish before changing models.</p>' : ''}`;
  // The model being worked on comes first, so its progress is in view however long the list is.
  const now = MV.sets.filter(s => MV.job?.id === s.id), rest = MV.sets.filter(s => !now.includes(s));
  list.innerHTML = [[MV.job?.kind === 'delete' ? 'Deleting' : 'Downloading', now], ['On this computer', rest.filter(s => s.complete)],
                    ['Available to download', rest.filter(s => !s.complete)]]
    .map(([title, sets]) => sets.length ? `<h4>${title}</h4>${sets.map(modelCard).join('')}` : '').join('');
  for (const id of open) { const d = $(`[data-set="${id}"] details`, list); if (d) d.open = true; }
  if (act) $(`${set ? `[data-set="${set}"] ` : ''}[data-mact="${act}"]`, $('#modelsView'))?.focus();
}
function initModels() {
  document.addEventListener('click', e => { if (e.target.closest('[data-open-models]')) showModels(true); });
  $('#modelsView').addEventListener('click', e => {
    const b = e.target.closest('[data-mact]');
    if (b) modelsDo(b.dataset.mact, b.closest('[data-set]')?.dataset.set);
  });
  window.sutdio.onShowModels(() => showModels(true));
  window.sutdio.onModels((event, payload) => {
    if (event === 'view') { MV = payload; renderModels(); return; }
    if (!MV) return;
    MV.job = payload; syncModelsCount();
    const bar = $('#modelsProgress');
    if (bar) bar.outerHTML = modelsProgress(payload); else renderModels();
  });
  window.addEventListener('focus', () => { if (modelsOpen()) modelsDo('view'); });   // files may have changed in the meantime
  modelsDo('view');   // after a reload, a download may already be running
}

function renderGallery() {
  const host = $('#gallery'); host.innerHTML = '';
  const total = { all: S.runs.length, images: 0, videos: 0, failed: 0 };
  for (const r of S.runs) {
    if ((r.outputs || []).some(o => o.kind === 'image')) total.images++;
    if ((r.outputs || []).some(o => o.kind === 'video')) total.videos++;
    if (r.status === 'error') total.failed++;
  }
  for (const k of Object.keys(total)) { const el = document.getElementById('fc-' + k); if (el) el.textContent = total[k]; }
  const matching = S.runs.filter(runMatches);
  const shown = matching.slice(0, 60);
  $('#libCount').textContent = matching.length ? `${matching.length} ${matching.length === 1 ? 'result' : 'results'}` : '';
  const prevShown = new Set(S.gShown.map(r => r.id));   // entrance plays only for newcomers
  S.gShown = shown;
  if (!shown.length) {
    const box = document.createElement('div'); box.className = 'gempty';
    if (!S.runs.length && needsModel()) box.innerHTML = `<div class="ge-mark">${icon('blocks', 'i')}</div><h3>First, get a <em>model</em></h3>
      <p>SUTDio needs an image model before it can make anything. The list shows each one's size and whether it suits this computer.</p>
      <button type="button" class="accentbtn" data-open-models>Download a model</button>`;
    else if (!S.runs.length) box.innerHTML = `<div class="ge-mark">${icon('wand', 'i')}</div><h3>Start with a <em>sentence</em></h3>
      <p>Describe a picture in the field below, then press <kbd>${KEY_MOD}</kbd> <kbd>↵</kbd>.<br>Every result lands here with the settings that made it.</p>`;
    else box.innerHTML = `<div class="ge-mark">${icon('search', 'i')}</div><h3>No matches</h3>
      <p>Nothing matches filter “${esc(S.gFilter)}”${S.gQ ? ` or search “${esc(S.gQ)}”` : ''}.</p>
      <button type="button" id="gClearFilter">Clear filters</button>`;
    host.append(box);
    $('#gClearFilter')?.addEventListener('click', () => {
      S.gQ = ''; $('#gSearch').value = ''; setGalleryFilter('all');
    });
    updateBulk();
    return;
  }
  for (const run of shown) {
    const el = cardEl(run, shown);
    if (!prevShown.has(run.id)) el.classList.add('enter');
    host.append(el);
  }
  updateBulk();
}
function cardEl(run, shown) {
  const c = document.createElement('div');
  const head = `${esc(MODE_LBL[run.mode])}${run.vmode ? ` · ${esc(run.vmode)}` : ''}`
    + `${run.promptSource === 'builder' ? ` · <span title="Prompt assembled with the Prompt builder">${icon('blocks')}builder</span>` : ''} · seed ${esc(run.seed)}`;
  const cap = (meta) => `<div class="cap"><p class="ptxt" title="${esc(run.prompt)}">${esc(run.prompt || 'Untitled')}</p>${meta}</div>`;
  if (run.status === 'queued' || run.status === 'running') {
    c.className = `card ${run.status === 'running' ? 'run' : 'queue'}`;
    const live = run.status === 'running' && S.liveUrl ? `<img class="live" src="${S.liveUrl}" alt="Live preview">` : '';
    c.innerHTML = `<div class="thumb pending">${live}<div class="spin"></div><span class="plabel">${run.status === 'running' ? 'Generating' : 'Queued'}</span></div>`
      + cap(`<div class="meta">${head}</div><div class="meta sub">${esc(run.summary)}</div>`);
    return c;
  }
  const outs = run.outputs || [];
  const first = outs[0];
  const media = first
    ? (first.kind === 'video'
        ? `<video src="${viewUrl(first)}" preload="metadata" muted loop playsinline></video>`
        : `<img src="${viewUrl(first)}" loading="lazy" decoding="async" alt="${esc((run.prompt || 'result').slice(0, 80))}">`)
    : run.status === 'error' ? icon('warn') : '';
  const secs = run.t1 ? ` · ${((run.t1 - (run.tStart || run.t0)) / 1000).toFixed(0)}s` : '';
  const badge = run.status === 'error' ? `<span class="tag bad">Failed</span>`
    : first?.kind === 'video' ? `<span class="tag">${icon('film')}Video${outs.length > 1 ? ` +${outs.length - 1}` : ''}</span>`
    : outs.length > 1 ? `<span class="tag">+${outs.length - 1}</span>` : '';
  c.className = 'card ' + (run.status === 'error' ? 'error' : 'done') + (S.sel.has(run.id) ? ' sel' : '');
  c.innerHTML = `<div class="thumb">${media}${badge}
      <label class="sel-box"><input type="checkbox" ${S.sel.has(run.id) ? 'checked' : ''} aria-label="Select run ${esc(run.id)}"></label>
    </div>`
    + cap(`<div class="meta">${head}${secs}</div>`
      + (run.status === 'error' ? `<div class="errtxt">${esc(run.error)}</div>` : '')
      + `<div class="meta sub">${esc(run.summary)}${run.loras?.length ? ' · ' + esc(run.loras.join(', ')) : ''}</div>`)
    + `<div class="acts"></div>`;
  const acts = $('.acts', c);
  const act = (ic, title, fn) => {
    const b = document.createElement('button');
    b.type = 'button'; b.innerHTML = icon(ic); b.title = title; b.setAttribute('aria-label', title);
    b.onclick = e => { e.stopPropagation(); fn(); };
    acts.append(b);
  };
  if (first?.kind === 'image') {
    const asset = { filename: first.filename, subfolder: first.subfolder, type: first.type, kind: 'image' };
    act('wand', 'Refine: fix one thing in this result', () => refineResult(asset));
    act('send', 'Use as Picture 1 in Image to Image', () => sendTo('i2i', asset));
    act('plus', 'Add to Multi-image pictures', () => sendTo('multi', asset));
    act('film', 'Use as first frame', () => sendTo('first', asset));
    act('film', 'Use as last frame', () => sendTo('last', asset));
    c.querySelectorAll('img').forEach(im => {
      im.draggable = true;
      im.ondragstart = e => e.dataTransfer.setData('application/x-h3asset', JSON.stringify(asset));
    });
  }
  if (run.restore) act('refresh', 'Restore every setting of this run', () => restore(run));
  act('dice', 'Copy seed into the form', () => { setVal('seed', run.seed); persistForm(); toast('info', 'Seed copied', String(run.seed)); });
  if (run.info) act('info', 'Run info', () => modal(`<pre>${esc(run.info)}</pre>`));
  if (first) { const a = document.createElement('a'); a.href = viewUrl(first); a.download = first.filename; a.title = 'Download'; a.setAttribute('aria-label', 'Download'); a.innerHTML = icon('dl'); acts.append(a); }
  act('trash', 'Remove from list (file stays on disk)', () => { S.runs = S.runs.filter(r => r !== run); delete S.byId[run.id]; S.sel.delete(run.id); saveRuns(); renderGallery(); });
  const cb = $('.sel-box input', c);
  cb.onclick = e => e.stopPropagation();
  cb.onchange = () => {
    cb.checked ? S.sel.add(run.id) : S.sel.delete(run.id);
    c.classList.toggle('sel', cb.checked);
    updateBulk();
  };
  $('.thumb', c).onclick = () => lbOpen(shown, shown.indexOf(run), c);
  return c;
}

/* lightbox over the filtered list */
let LB = null;
function lbOpen(items, i, trigger) { LB = { items, i, trigger }; lbRender(); $('#modalClose').focus(); }
function lbRender() {
  const run = LB.items[LB.i];
  if (!run) { lbClose(); return; }
  const nav = `<div class="lbbar"><button type="button" class="icon-btn" id="lbPrev" aria-label="Previous run">${icon('arrow-l')}</button>`
    + `<span class="muted small">${LB.i + 1} / ${LB.items.length} · ${esc(MODE_LBL[run.mode])} · seed ${esc(run.seed)}</span>`
    + `<button type="button" class="icon-btn" id="lbNext" aria-label="Next run">${icon('arrow-r')}</button></div>`;
  const media = (run.outputs || []).map(o => o.kind === 'video'
    ? `<video src="${viewUrl(o)}" controls autoplay loop playsinline></video>`
    : `<img src="${viewUrl(o)}" alt="">`).join('')
    || `<p class="muted" style="padding:12px">No outputs (still ${esc(run.status)}).</p>`;
  LB.html = nav + media + `<p class="lbcap">${esc(run.prompt)}</p>`;
  $('#modalBody').innerHTML = LB.html;
  $('#modal').classList.remove('hidden');
  $('#lbPrev').onclick = () => lbStep(-1);
  $('#lbNext').onclick = () => lbStep(1);
}
function lbStep(d) {
  if (!LB) return;
  const id = document.activeElement?.id;
  LB.i = (LB.i + d + LB.items.length) % LB.items.length;
  lbRender();
  if (id === 'lbPrev' || id === 'lbNext') $('#' + id).focus();   // the bar was just rebuilt
}
function lbClose() {
  const t = LB && LB.trigger; LB = null;
  $('#modal').classList.add('hidden');
  if (t && document.contains(t)) t.focus();
}
function sendTo(key, asset) {
  return measure(asset).then(a => {
    const target = { i2i: 'i2i', multi: 'multi', first: 'video', last: 'video' }[key];
    if (S.mode !== target) setMode(target);   // first, because the picture limit depends on that tab's model
    if (key !== 'multi') S.lists[key] = [a];
    else if (S.lists.multi.length < pictureLimit('multi')) S.lists.multi.push(a);
    else toast('warn', 'Picture slots are full', `This model takes up to ${pictureLimit('multi')} pictures. Remove one first.`);
    if (key === 'first' && radio('vmode') !== 'firstlast') $('input[name=vmode][value=first]').checked = true;
    if (key === 'last') $('input[name=vmode][value=firstlast]').checked = true;
    changed(); persistForm();
  });
}
/* "Refine": a follow-up edit on a result with one goal. Fixing one thing per round on the
   output beats regenerating from scratch with a longer prompt. */
const BLD_REFINE = { refine: true, subs: [{ what: '', rel: 'partial', detail: '' }], adds: [],
  target: 'is the same image with one change: ', instruction: '',
  changes: 'everything outside the edited area stays as it is; the camera angle and framing remain the same', texts: [] };
async function refineResult(asset) {
  const cur = S.bld.i2i, typed = x => String(x || '').trim();
  const has = cur && (typed(cur.target) || typed(cur.instruction) || typed(cur.changes) || (cur.subs || []).some(s => typed(s.what) || typed(s.detail))
    || (cur.adds || []).some(a => typed(a.what)) || (cur.texts || []).some(t => typed(t.text)));
  if (has && !cur.refine && !await confirmDialog('Replace your Image to Image builder draft?',
    'Refining starts a fresh draft for one change to this result. The prompt box is not touched.', { okLabel: 'Refine', danger: false })) return;
  await sendTo('i2i', asset);
  S.bld.i2i = JSON.parse(JSON.stringify(BLD_REFINE)); saveBld();
  openBuilder();
  const what = $('#bSubjects .bwhat'); if (what) what.focus();
}
function restore(run) {
  const r = run.restore, form = cleanSnap(r.form), used = form.v.model;
  // References once ran on the text and frames model. Ask for the same build of the model that fits.
  if (r.mode === 'video' && typeof used === 'string') form.v = { ...form.v, model: asVideoType(used, form.v['radio:vmode']) };
  persistForm();
  S.mode = r.mode; save('mode', r.mode);
  $$('#tabs button').forEach(b => { const on = b.dataset.mode === r.mode; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  S.sel.clear(); updateBulk();
  fillModeOptions();
  applySnap(form);
  // The first pass selects the run's model. Rebuild loader options for that model,
  // then apply the form again so its encoder and VAE are available.
  fillModeOptions();
  applySnap(form);
  S.lists = { control: [], regions: [], ...JSON.parse(JSON.stringify(cleanLists(r.lists))) };
  S.guides = Array.isArray(r.guides) ? JSON.parse(JSON.stringify(r.guides.filter(validGuide))) : [];
  S.mossTask = mossTask();   // the run's own settings stand
  setVal('seed', run.seed);
  renderLoras(); changed(); persistForm();
  syncLastModel();
  if (form.v.model !== used)
    toast('warn', 'This run used a different model', `It ran on ${used}, which is not made for ${radio('vmode') === 'ref' ? 'References' : 'this video type'}. `
      + (val('model') ? `${val('model')} is selected instead, so the result will differ.` : 'No model that fits is selected.'));
}
function modal(html) {
  rememberFocus();
  $('#modalBody').innerHTML = html; $('#modal').classList.remove('hidden');
  $('#modalClose').focus();
}

/* ───────── dialog focus ───────── */
let focusBack = null;
function rememberFocus() { if ($('#modal').classList.contains('hidden')) focusBack = document.activeElement; }
function restoreFocus() {
  const el = focusBack; focusBack = null;
  if (el && el !== document.body && document.contains(el)) el.focus();
}
/* The dialog on top: #modal can open over the builder. */
const topDialog = () => ['#modal', '#builder'].map(s => $(s)).find(d => !d.classList.contains('hidden')) || null;
/* Where Tab goes at the edge of an open dialog, or null to let the browser move on. */
function trapTarget(items, active, back) {
  if (!items.length) return null;
  const at = items.indexOf(active);
  if (at === -1) return items[back ? items.length - 1 : 0];
  if (back && at === 0) return items[items.length - 1];
  if (!back && at === items.length - 1) return items[0];
  return null;
}
function trapTab(e) {
  const host = topDialog(); if (!host) return;
  const items = $$('a[href], button, input, select, textarea, summary, video[controls], [tabindex]', host)
    .filter(el => !el.disabled && el.tabIndex >= 0 && el.offsetParent);
  const to = trapTarget(items, document.activeElement, e.shiftKey);
  if (to) { e.preventDefault(); to.focus(); }
}

/* ───────── connection ───────── */
async function heartbeat() {
  try {
    const st = await api('system_stats');
    const was = S.online; S.online = true;
    S.comfy = String(st.system?.comfyui_version || '');
    const d = st.devices?.[0];
    const gpu = d ? d.name.replace(/^cuda:\d+\s*/, '').split(':')[0].trim() : '';
    $('#vram').textContent = d ? `${(d.vram_free / 2 ** 30).toFixed(1)} GB free` : '';
    $('#connText').textContent = 'Connected';
    $('#statusInfo').innerHTML = [`Connected · version ${esc(S.comfy || 'unknown')}`,
      d && esc(gpu), d && `VRAM ${(d.vram_free / 2 ** 30).toFixed(1)} of ${(d.vram_total / 2 ** 30).toFixed(1)} GB free`]
      .filter(Boolean).map(x => `<span>${x}</span>`).join('');
    $$('[data-act="start"]').forEach(b => b.classList.add('hidden'));
    $('#offlineNote').classList.add('hidden');
    $('#stopComfy').classList.remove('hidden');
    if (!was) {
      await loadInfo(); applySnap(cleanSnap(load('form.' + S.mode, null)));
      syncLastModel(); renderLoras(); refresh(); renderGallery(); pollPending();
    }
  } catch {
    S.online = false;
    $('#connText').textContent = 'ComfyUI offline'; $('#vram').textContent = '';
    $('#statusInfo').innerHTML = '<span>Not reachable at the configured address.</span>';
    $$('[data-act="start"]').forEach(b => b.classList.remove('hidden'));
    $('#offlineNote').classList.remove('hidden');
    $('#stopComfy').classList.add('hidden');
  }
  setRunbar();
}

/* ───────── wiring ───────── */
/* Sliding glass pill behind the active segment of every segmented control
   (mode tabs, gallery filters, radio segs). Purely visual: it follows the
   .on / :checked state app.js already manages. Geometry is re-read through
   placeAllSegs(), called after every state change that can move a segment;
   a ResizeObserver covers size drift (filter count badges) and reflows. */
const segTracks = () => $$('.seg-track, .seg');
function segPlace(t) {
  let ind = t.querySelector('.seg-ind');
  if (!ind) {
    ind = document.createElement('i');
    ind.className = 'seg-ind'; ind.setAttribute('aria-hidden', 'true');
    t.append(ind); t.classList.add('has-ind');
  }
  const a = t.querySelector('button.on, input:checked + span');
  if (!a || !a.offsetWidth) { ind.style.opacity = '0'; return; }
  ind.style.opacity = '1';
  ind.style.left = a.offsetLeft + 'px';
  ind.style.width = a.offsetWidth + 'px';
  ind.style.top = a.offsetTop + 'px';
  ind.style.height = a.offsetHeight + 'px';
  requestAnimationFrame(() => ind.classList.add('in'));   // animate only after first paint
}
let segRaf = 0;
function placeAllSegs() {
  if (segRaf) return;   // coalesce bursts (keystrokes, RO callbacks) into one reflow next frame
  segRaf = requestAnimationFrame(() => { segRaf = 0; segTracks().forEach(segPlace); });
}
function initSegIndicators() {
  const ro = new ResizeObserver(placeAllSegs);
  segTracks().forEach(t => {
    ro.observe(t);
    t.querySelectorAll('button, label > span').forEach(el => ro.observe(el));
  });
  // Builder pickers are rebuilt each refresh, so watch radios globally:
  // any radio click (or keyboard choice) moves its pill on that same click,
  // even when the handler never runs refresh().
  addEventListener('change', e => {
    const t = e.target;
    if (t instanceof HTMLInputElement && t.type === 'radio') placeAllSegs();
  }, true);
  addEventListener('resize', placeAllSegs);
  placeAllSegs();
}
/* Live sizes as CSS variables: the toolbar height places the panes below it, and the
   floating composer's height pads the results grid so the last row can scroll clear of it. */
function measureInto(el, name) {
  let last = 0;
  new ResizeObserver(() => {
    const h = Math.round(el.getBoundingClientRect().height);
    if (h && h !== last) { last = h; document.documentElement.style.setProperty(name, h + 'px'); }
  }).observe(el);
}
/* Sidebar and inspector: docked on wide windows (closing is remembered), overlays on narrow ones. */
const SB_NARROW = 760, INSP_NARROW = 1100;
function syncPaneToggles() {
  const b = document.body;
  $('#sbToggle').setAttribute('aria-expanded', innerWidth <= SB_NARROW ? b.classList.contains('sb-open') : !b.classList.contains('sb-closed'));
  $('#inspToggle').setAttribute('aria-expanded', innerWidth <= INSP_NARROW ? b.classList.contains('insp-open') : !b.classList.contains('insp-closed'));
}
function togglePane(kind, narrowAt) {
  const b = document.body;
  if (innerWidth <= narrowAt) {
    const other = kind === 'sb' ? 'insp-open' : 'sb-open';
    b.classList.remove(other);
    b.classList.toggle(kind + '-open');
  } else {
    b.classList.toggle(kind + '-closed');
    save('panes', { sb: b.classList.contains('sb-closed'), insp: b.classList.contains('insp-closed') });
  }
  syncPaneToggles();
}
function initPanes() {
  const st = load('panes', {});
  document.body.classList.toggle('sb-closed', !!st.sb);
  document.body.classList.toggle('insp-closed', !!st.insp);
  $('#sbToggle').onclick = () => togglePane('sb', SB_NARROW);
  $('#inspToggle').onclick = () => togglePane('insp', INSP_NARROW);
  $('#scrim').onclick = () => { document.body.classList.remove('sb-open', 'insp-open'); syncPaneToggles(); };
  addEventListener('resize', syncPaneToggles);
  syncPaneToggles();
}
/* ComfyUI status popover, anchored to the toolbar pill. */
function setPop(open) {
  $('#statusPop').classList.toggle('hidden', !open);
  $('#statusPill').setAttribute('aria-expanded', open);
}
function initStatusPop() {
  $('#statusPill').onclick = e => { e.stopPropagation(); setPop($('#statusPop').classList.contains('hidden')); };
  document.addEventListener('click', e => { if (!e.target.closest('.status-wrap')) setPop(false); });
}
function init() {
  $('#go').title = `Generate (${KEY_MOD === '⌘' ? '⌘↩' : 'Ctrl+Enter'})`;
  initSegIndicators();
  measureInto($('header.top'), '--head-h');
  measureInto($('#composer'), '--composer-h');
  initPanes();
  initStatusPop();
  S.runs = load('runs', []).filter(validRun);
  S.runs.forEach(r => { S.byId[r.id] = r; });
  const as = load('assets', null);
  if (as) { Object.assign(S.lists, cleanLists(as.lists)); S.guides = Array.isArray(as.guides) ? as.guides.filter(validGuide) : []; }
  S.bld = load('builder', {});
  S.bld.t2i = Object.assign(bldBlank('t2i'), isObj(S.bld.t2i) ? S.bld.t2i : {});
  for (const m of ['i2i', 'multi']) S.bld[m] = Object.assign(bldBlank('edit'), isObj(S.bld[m]) ? S.bld[m] : {});
  for (const m of ['video', 'ref']) S.bld[m] = vidDraft(S.bld[m]);
  const mode = load('mode', 't2i');
  S.mode = isMode(mode) ? mode : 't2i';
  applyTheme(storedTheme());
  initBands();
  const gf = load('galleryFilter', { f: 'all', q: '' });
  S.gFilter = ['all', 'images', 'videos', 'failed'].includes(gf.f) ? gf.f : 'all';
  S.gQ = typeof gf.q === 'string' ? gf.q : '';
  $$('#tabs button').forEach(b => {
    b.onclick = () => setMode(b.dataset.mode);
    const on = b.dataset.mode === S.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on);
    b.tabIndex = on ? 0 : -1;
  });
  $('#tabs').addEventListener('keydown', e => {
    const tabs = $$('#tabs button');
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    let n = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') n = (i + 1) % tabs.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = tabs.length - 1;
    if (n === null) return;
    e.preventDefault();
    setMode(tabs[n].dataset.mode);
    tabs[n].focus();
  });
  $('#gSearch').value = S.gQ;
  $$('.gfilter .fbtn').forEach(b => { b.classList.toggle('on', b.dataset.filter === S.gFilter); b.setAttribute('aria-pressed', b.dataset.filter === S.gFilter); });
  $('#libTitle').textContent = LIB_TITLE[S.gFilter];
  const d = DEFAULTS[group(S.mode)];
  setVal('steps', d.steps); setVal('prefix', d.prefix);
  applySnap(cleanSnap(load('form.' + S.mode, null)));
  syncLastModel();

  const onFormInput = e => {
    // Selects fire input before change. Leave both to onFormChange, which compares the
    // old model with the new one before anything is saved or refreshed.
    if (e.target.id === 'model' || e.target.id === 'profile') return;
    if (e.target.id === 'prompt') S.promptSource = 'raw';
    if (e.target.closest('#builder')) {   // builder fields write straight to state; only the preview refreshes
      if (e.target.bld || e.target.dataset.add) { syncBldField(e.target); return; }
      const key = BLD_TEXT_FIELDS[e.target.id];
      if (key) { bldState()[key] = e.target.value; saveBld(); }
      if (e.target.id === 'b-noText') { bldState().noText = e.target.checked; saveBld(); renderBuilder(); return; }
      if (e.target.id === 'b-syncRatio') { S.bld.syncRatio = e.target.checked; saveBld(); }
      updateBldOut(); return;
    }
    if (e.target.id === 'vWidth' || e.target.id === 'vHeight') setVal('vAspect', 'custom');
    if (e.target.id === 'mp') S.mpChosen = true;
    if (e.target.matches('[data-persist]')) persistForm();
    if (e.target.name === 'vmode' || e.target.id === 'refVidAudio') changed(); else refresh();
  };
  const onFormChange = e => {
    if (!e.target.matches('select[data-persist]')) return;
    if (e.target.id !== 'model' && e.target.id !== 'profile') {
      if (e.target.id === 'ctlKind') fillModeOptions();
      persistForm();
      refresh();
      syncLastModel();
      S.lastProfile = modelProfile();
      return;
    }
    // Model and profile changes share one path. The prompt field is never touched
    // here, so the current prompt and pictures carry over across models and profiles;
    // each mode keeps its own saved draft.
    const previousModel = S.lastModel;
    const previousProfile = S.lastProfile ?? profileForName(previousModel);
    const previousSteps = +val('steps'), previousSampler = val('sampler');
    // The model menu and the checkpoint list are in different panes, so keep them in
    // agreement: picking a model loads its file, and picking a file that names another
    // model hands the menu back to Auto. Renamed files say nothing and are left alone.
    if (modelContradictsProfile()) {
      if (e.target.id === 'model') setVal('profile', 'auto');
      else {
        const file = checkpointForProfile(explicitProfile());
        if (file) setVal('model', file);
        else toast('warn', `${PROFILE_LABELS[explicitProfile()]} not found`, 'If you renamed the checkpoint, choose its file under Models & LoRAs.');
      }
    }
    fillModeOptions();
    const nextProfile = modelProfile();
    const sampling = samplingProfileForProfiles(previousProfile, nextProfile, previousSteps, previousSampler, S.mode, val('model'));
    const familyChange = isProfileFamilyChange(previousProfile, nextProfile);
    const enteringCompact = !isCompactProfile(previousProfile) && isCompactProfile(nextProfile);
    if (sampling === 'flux2') setFlux2Defaults();
    else if (sampling === 'moss') setMossDefaults();
    else if (sampling === 'h3-official') { setVal('steps', 6); setVal('sampler', 'euler'); setVal('scheduler', 'simple'); }
    else if (sampling === 'h3-custom') {
      setVal('steps', DEFAULTS.img.steps); setVal('sampler', DEFAULTS.img.sampler); setVal('scheduler', 'simple');
    }
    // The compact models start from their recommended 1 MP, not the H3 size.
    // Remember the H3 size so going back restores it. The entry size is a
    // profile default, not a user choice, so a later 3 MP is only stale if
    // the user never picked a size in this profile.
    if (sampling && enteringCompact) {
      S.prevH3Mp = +val('mp'); S.mpChosen = false; setVal('mp', 1);
      setVal('aspect', S.mode === 't2i' ? '1:1' : 'source image');
    }
    if (familyChange && !isCompactProfile(nextProfile)) setVal('mp', S.prevH3Mp ?? 3);
    if (familyChange || enteringCompact) {
      S.loras = [];
      renderLoras();
    } else trimForeignLoras();
    persistForm();
    refresh();
    syncLastModel();
    S.lastProfile = nextProfile;
  };
  $$('[data-form]').forEach(r => { r.addEventListener('input', onFormInput); r.addEventListener('change', onFormChange); });
  $('#tagChips').onclick = e => { const t = e.target.dataset.tag; if (t) insertAtCursor(t); };
  $$('.presets [data-mp]').forEach(b => b.onclick = () => { setVal('mp', b.dataset.mp); S.mpChosen = true; persistForm(); refresh(); });
  // The desktop app alone can change the models folder; a plain browser has no such bridge.
  if (window.sutdio?.models) {
    $$('[data-models]').forEach(el => el.classList.remove('hidden'));
    initModels();
    window.sutdio.onModelsChanged(async () => { if (S.online) { await loadInfo(); refresh(); renderGallery(); } });
  }
  initMossPanels();
  $('#dice').onclick = () => { setVal('seed', randSeed()); persistForm(); };
  $('#addLora').onclick = () => { S.loras.push({ name: compactImage() ? 'None' : turboLora() || 'None', strength: S.mode === 'video' ? 1 : 0.38 }); renderLoras(); persistForm(); };
  $('#addGuideImg').onclick = () => { S.guides.push({ kind: 'image', asset: null, frame: 0 }); changed(); };
  $('#addGuideAud').onclick = () => { S.guides.push({ kind: 'audio', asset: null, frame: 0 }); changed(); };
  $$('[data-addtext]').forEach(btn => btn.onclick = () => { bldState().texts.push({ text: '', where: '' }); saveBld(); renderBuilder(); });
  $('#bAddObj').onclick = () => {
    const b = bldState(); (b.adds || (b.adds = [])).push(bldAddBlank()); saveBld(); renderBuilder();
    const ins = $$('#bAdds [data-add="what"]'); if (ins.length) ins[ins.length - 1].focus();
  };
  $('#bUse').onclick = () => applyBld(false);
  $('#bAppend').onclick = () => applyBld(true);
  $('#bCopy').onclick = async () => {
    const txt = assemblePrompt();
    if (!txt.trim()) return toast('warn', 'Nothing to copy', 'Fill at least one step first.');
    try { await navigator.clipboard.writeText(txt); toast('ok', 'Prompt copied', `${txt.length} characters`); }
    catch { showErr('Clipboard blocked by the browser. Select the text in the preview and copy manually.'); }
  };
  $('#bClear').onclick = async () => {
    if (assemblePrompt().trim()
      && !await confirmDialog('Clear the builder steps?', 'Your draft for this mode is erased. The prompt box is not touched.', { okLabel: 'Clear steps' })) return;
    S.bld[bldKey()] = bldBlank(bldVariant()); saveBld(); renderBuilder();
  };
  $('#bExample').onchange = () => bldExample($('#bExample').value);
  $('#bGuide').onclick = bldGuide;
  $('#bldBtn').onclick = openBuilder;
  $('#bldClose').onclick = closeBuilder;
  $('#bLangs').innerHTML = VID_LANGS.map(l => `<option value="${l}"></option>`).join('');
  $('#bAddShot').onclick = () => {
    const shots = bldState().shots, before = shots.length > 1 ? +shots[shots.length - 1].at || 0 : 0;
    shots.push(vidShot(Math.round((before + vidSeconds()) * 5) / 10)); saveBld(); renderBuilder();
    $$('#bShots textarea').pop().focus();
  };
  $$('[data-addref]').forEach(btn => btn.onclick = () => $(`[data-list="${btn.dataset.addref}"] .drop`)?.click());
  renderBSugg();
  $('#builder').onclick = e => { if (e.target.id === 'builder') closeBuilder(); };
  $('#go').onclick = generate;
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      // while writing in the builder, the same shortcut applies the draft instead of generating
      const inBld = bldOpen() && e.target.closest('#bldBody');
      if (inBld) applyBld(false); else if (!modelsOpen()) generate();
      return;
    }
    if (e.key === 'Tab') { trapTab(e); return; }
    if (e.key === 'Escape') {
      if (confirmResolve) closeConfirm(false);
      else if (LB) lbClose();
      else if (!$('#modal').classList.contains('hidden')) hideModal();
      else if (!$('#statusPop').classList.contains('hidden')) { setPop(false); $('#statusPill').focus(); }
      else if (bldOpen()) closeBuilder();
      else if (document.body.matches('.sb-open, .insp-open')) { document.body.classList.remove('sb-open', 'insp-open'); syncPaneToggles(); }
      return;
    }
    if (LB && !$('#modal').classList.contains('hidden')) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); lbStep(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); lbStep(1); }
    }
  });
  document.addEventListener('paste', async e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (!files.length || modelsOpen()) return;
    const key = { i2i: 'i2i', multi: 'multi' }[S.mode] || (S.mode === 'video' && radio('vmode') === 'ref' ? 'refImg' : S.mode === 'video' && radio('vmode') !== 't2v' ? 'first' : null);
    if (key) { e.preventDefault(); addFiles(key, files); }
  });
  $('#showApi').onclick = () => {
    const errs = check().filter(x => !/prompt/i.test(x));
    if (errs.length) return showErr(errs.join('\n'));
    const json = JSON.stringify(build(+val('seed') || 0), null, 2);
    modal(`<div class="row between"><b>ComfyUI API prompt</b><span class="row"><button class="ghost" id="cpy">Copy</button>
      <a class="ghost" download="h3_${S.mode}_api.json" href="data:application/json,${encodeURIComponent(json)}">Download</a></span></div>
      <textarea readonly>${esc(json)}</textarea>`);
    $('#cpy').onclick = () => navigator.clipboard.writeText(json);
  };
  const interrupt = () => post('interrupt', {}).catch(e => showErr(e.message));
  $('#interrupt').onclick = () => { setPop(false); interrupt(); };
  $('#runStop').onclick = interrupt;
  $('#clearQueue').onclick = async () => {
    setPop(false);
    await post('queue', { clear: true }).catch(e => showErr(e.message));
    S.runs.filter(r => r.status === 'queued').forEach(r => finish(r, 'error', 'Removed from queue'));
  };
  $('#freeMem').onclick = () => post('free', { unload_models: true, free_memory: true }).then(heartbeat).catch(e => showErr(e.message));
  const starts = $$('[data-act="start"]');
  starts.forEach(b => b.onclick = async () => {
    starts.forEach(x => { x.textContent = 'Starting…'; x.disabled = true; });
    await fetch('/api/start-comfy', authed({ method: 'POST' }));
    const t = setInterval(async () => {
      await heartbeat();
      if (S.online) { clearInterval(t); starts.forEach(x => { x.textContent = 'Start ComfyUI'; x.disabled = false; }); setPop(false); }
    }, 3000);
  });
  $('#stopComfy').onclick = async () => {
    setPop(false);
    if (!await confirmDialog('Stop ComfyUI', 'Any running generation will be cancelled.', { okLabel: 'Stop ComfyUI' })) return;
    const btn = $('#stopComfy');
    const done = () => { btn.textContent = 'Stop ComfyUI'; btn.disabled = false; };
    btn.textContent = 'Stopping…'; btn.disabled = true;
    try {
      const r = await fetch('/api/stop-comfy', authed({ method: 'POST' }));
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || r.statusText);
      let tries = 0;
      const t = setInterval(async () => {
        await heartbeat();
        if (!S.online || ++tries > 20) {
          clearInterval(t); done();
          if (S.online) showErr('ComfyUI is still running.');
        }
      }, 1000);
    } catch (e) { showErr('Could not stop ComfyUI: ' + e.message); done(); }
  };
  $('#clearGallery').onclick = async () => {
    if (S.runs.every(r => r.status === 'queued' || r.status === 'running')) return;
    if (!await confirmDialog('Clear the results list?', 'Finished runs disappear from the panel; the files stay on disk in ComfyUI.', { okLabel: 'Clear list' })) return;
    S.runs = S.runs.filter(r => r.status === 'queued' || r.status === 'running');
    S.sel.clear();
    saveRuns(); renderGallery();
  };

  /* gallery filter, search, bulk actions, theme */
  $('#gSearch').oninput = e => { showModels(false); S.gQ = e.target.value.trim(); saveGFilter(); renderGallery(); };
  $$('.gfilter .fbtn').forEach(b => b.onclick = () => setGalleryFilter(b.dataset.filter));
  $('#bulkClear').onclick = () => { S.sel.clear(); renderGallery(); };
  $('#bulkDel').onclick = async () => {
    const n = S.sel.size; if (!n) return;
    if (!await confirmDialog(`Remove ${n} run${n > 1 ? 's' : ''} from the list?`, 'The files stay on disk in ComfyUI.', { okLabel: 'Remove', danger: true })) return;
    S.runs = S.runs.filter(r => !S.sel.has(r.id));
    [...S.sel].forEach(id => delete S.byId[id]);
    S.sel.clear(); saveRuns(); renderGallery();
    toast('ok', `Removed ${n} run${n > 1 ? 's' : ''}`, 'Files were not deleted.');
  };
  $('#bulkDl').onclick = () => {
    let n = 0;
    for (const id of S.sel) for (const o of S.byId[id]?.outputs || []) {
      setTimeout(() => { const a = document.createElement('a'); a.href = viewUrl(o); a.download = o.filename; a.click(); }, n++ * 150);
    }
    if (!n) toast('warn', 'Nothing to download', 'The selection has no output files yet.');
  };
  $('#bulkEdit').onclick = () => {
    const assets = [...S.sel].map(id => S.byId[id]).flatMap(r => (r?.outputs || []).filter(o => o.kind === 'image'))
      .map(o => ({ filename: o.filename, subfolder: o.subfolder, type: o.type, kind: 'image' }));
    if (!assets.length) return toast('warn', 'Nothing to send', 'Select runs that produced images.');
    if (assets.length === 1) { sendTo('i2i', assets[0]); return; }
    if (S.mode !== 'multi') setMode('multi');
    const max = pictureLimit('multi'), sent = assets.slice(0, Math.max(0, max - S.lists.multi.length));
    if (!sent.length) return toast('warn', 'Picture slots are full', `This model takes up to ${max} pictures. Remove one first.`);
    Promise.all(sent.map(measure)).then(list => { S.lists.multi.push(...list); changed(); });
    toast('ok', `Sent ${sent.length} of ${assets.length} images to Multi-image`, `Each becomes a Picture card (max ${max}).`);
  };
  $('#themeBtn').onclick = cycleTheme;
  $('#err').onclick = e => { if (e.target.closest('.err-x')) showErr(''); };
  $('#modalClose').onclick = hideModal;
  $('#modal').onclick = e => { if (e.target.id === 'modal') hideModal(); };

  S.mossTask = mossTask();
  renderLoras(); changed(); renderGallery(); placeAllSegs();
  connectWS(); heartbeat();
  setInterval(heartbeat, 5000);
  setInterval(setRunbar, 120);   // status strip ticker: elapsed/eta refresh between progress messages
  setInterval(pollPending, 3000);
}
init();
