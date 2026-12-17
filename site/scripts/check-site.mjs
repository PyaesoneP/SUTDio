/* Site guard. Fails the Pages build on the mistakes a hand-written site makes quietly.
   Run: node site/scripts/check-site.mjs        (from anywhere; paths resolve from the repo root)
   Deliberately dependency-free, like check-asar.js in the desktop tests. */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE_ONLY, BLOCKS, CONTRAST, AA, SHARED, appFontStack, blockTokens, contrast, decl, read } from './tokens.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = join(ROOT, 'site');
const RELEASES = 'https://github.com/PyaesoneP/SUTDio/releases';
const PLACEHOLDERS = new Set(['{{TAG}}', '{{DOWNLOAD_URL}}', '{{SIZE}}', '{{SHA256}}', '{{DATE}}']);
const HOSTS = new Set(['github.com', 'docs.comfy.org', 'huggingface.co', 'pyaesonep.github.io']);
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;

const bad = [];
const fail = (page, what) => bad.push(`${page}: ${what}`);

/* Build-generated paths live outside git: screenshots come from docs/screenshots, and brand files
   are copied from assets/. This maps a reference on a page to the file that will exist at deploy. */
function sourceFor(ref) {
  const clean = ref.replace(/^\.\//, '');
  if (clean.startsWith('assets/screenshots/')) {
    return join(ROOT, 'docs', 'screenshots', clean.replace('assets/screenshots/', ''));
  }
  if (clean.startsWith('assets/')) {
    const here = join(SITE, clean);
    if (existsSync(here)) return here;
    const rest = clean.replace('assets/', '');
    return existsSync(join(ROOT, 'assets', rest)) ? join(ROOT, 'assets', rest) : here;
  }
  return join(SITE, clean);
}

const pages = readdirSync(SITE).filter((f) => f.endsWith('.html')).sort();
if (!pages.length) { console.error('no pages in site/'); process.exit(1); }

const ids = new Map();
const bodies = new Map();
for (const page of pages) {
  const html = read(join(SITE, page));
  bodies.set(page, html);
  ids.set(page, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
}

for (const page of pages) {
  const html = bodies.get(page);

  for (const [needle, label] of [
    ['<!doctype html>', 'a lowercase doctype'],
    ['<html lang="en">', 'lang="en" on the html element'],
    ['<meta name="viewport"', 'a viewport meta'],
    ['<link rel="stylesheet" href="styles.css">', 'the shared stylesheet'],
    ['<script src="site.js" defer></script>', 'site.js loaded with defer (without it the reveal observer runs before the DOM exists and the page paints blank)'],
    ['<link rel="icon"', 'an SVG favicon'],
    ['class="skip" href="#main"', 'a skip link'],
    ['<main id="main">', 'a main landmark with id="main"'],
    ['property="og:image"', 'an og:image for link previews'],
    ['<link rel="canonical"', 'a canonical URL'],
  ]) {
    if (!html.includes(needle)) fail(page, `missing ${label}`);
  }

  const title = html.match(/<title>([^<]*)<\/title>/);
  if (!title || title[1].trim().length < 12) fail(page, 'the <title> is missing or too short to be useful');
  const desc = html.match(/<meta name="description" content="([^"]{40,})"/);
  if (!desc) fail(page, 'the description meta is missing or under 40 characters');
  const h1s = [...html.matchAll(/<h1\b/g)];
  if (h1s.length !== 1) fail(page, `expected one <h1>, found ${h1s.length}`);

  if (html.includes(EM_DASH) || html.includes(EN_DASH)) fail(page, 'an em dash or en dash in the copy (repo writing rule: use commas, periods, parentheses)');
  const emoji = html.match(EMOJI);
  if (emoji) fail(page, `an emoji in the copy: ${emoji[0]}`);
  if (/href="#"|href="TODO"|href=""|lorem ipsum/i.test(html)) fail(page, 'a dead or placeholder link');
  if (/http:\/\/(?!127\.0\.0\.1|localhost)/.test(html)) fail(page, 'an http:// reference to an outside host; those should all be https');

  for (const m of html.matchAll(/{{([\w_]+)}}/g)) {
    const token = `{{${m[1]}}}`;
    if (!PLACEHOLDERS.has(token)) fail(page, `unknown release placeholder ${token}`);
  }

  /* Links and assets. */
  for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const ref = m[1];
    if (ref.includes('{{')) continue;
    if (/^(mailto:|tel:)/.test(ref)) continue;
    if (/^https?:\/\//.test(ref)) {
      const host = new URL(ref).host;
      if (!HOSTS.has(host)) fail(page, `external host not on the allowlist: ${host}`);
      continue;
    }
    if (ref.startsWith('/')) { fail(page, `absolute path "${ref}" breaks under a project site subfolder`); continue; }
    if (ref.startsWith('#')) {
      if (!ids.get(page).has(ref.slice(1))) fail(page, `anchor ${ref} has no target on this page`);
      continue;
    }
    const [pathPart, frag] = ref.split('#');
    const onSite = !pathPart.includes('/') || pathPart.startsWith('assets/');
    if (!onSite) { fail(page, `reference "${ref}" leaves site/`); continue; }
    if (frag && pages.includes(pathPart) && !ids.get(pathPart).has(frag)) {
      fail(page, `anchor ${ref} has no target in ${pathPart}`);
    }
    const onDisk = pages.includes(pathPart) ? true : (() => {
      const src = sourceFor(dirname(page) === '.' ? pathPart : join(dirname(page), pathPart));
      return existsSync(src);
    })();
    if (!onDisk) fail(page, `no file for "${ref}" (checked ${sourceFor(pathPart)})`);
  }

  /* Images must not shift the layout while they load. The first capture sits above the fold and
     loads eagerly on purpose; everything after it waits. */
  let seen = 0;
  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    const tag = m[0];
    const attr = (name) => (new RegExp(` ${name}="([^"]*)"`)).exec(tag);
    if (!attr('alt')) fail(page, 'an <img> with no alt attribute');
    else if (attr('alt')[1].length < 20) fail(page, `alt text too short to describe the capture: "${attr('alt')[1]}"`);
    if (!attr('width') || !attr('height')) fail(page, 'an <img> without width and height');
    const src = attr('src');
    if (src && !attr('decoding')) fail(page, `${src[1]} has no decoding="async"`);
    if (src && seen > 0 && !tag.includes('loading="lazy"')) fail(page, `${src[1]} sits below the fold without loading="lazy"`);
    if (src && /\.(png|jpe?g)$/.test(src[1]) && statSync0(sourceFor(src[1])) / 1024 > 400) {
      fail(page, `${src[1]} is over 400 KB, the budget for raster art`);
    }
    seen++;
  }
}

function statSync0(p) { try { return statSync(p).size; } catch { return 0; } }

/* Screenshots: every capture in the repo should be used, and each pair needs both themes. */
const shots = readdirSync(join(ROOT, 'docs', 'screenshots')).filter((f) => f.endsWith('.webp'));
const index = bodies.get('index.html') || '';
for (const shot of shots) {
  if (!index.includes(`screenshots/${shot}`)) console.warn(`warn: docs/screenshots/${shot} is not shown on the landing page`);
}
for (const base of [...new Set(shots.map((f) => f.replace(/-(light|dark)\.webp$/, '')))]) {
  for (const theme of ['light', 'dark']) {
    if (!shots.includes(`${base}-${theme}.webp`)) fail('index.html', `capture ${base} has no ${theme} variant`);
  }
}

/* The palette must be the app's palette. */
const appCss = read(join(ROOT, 'static', 'style.css'));
const siteCss = read(join(SITE, 'styles.css'));
for (const block of BLOCKS) {
  let app, site;
  try {
    app = blockTokens(appCss, block);
    site = blockTokens(siteCss, block);
  } catch (e) {
    fail('styles.css', e.message);
    continue;
  }
  const names = block === ':root' ? [...SHARED, ...BASE_ONLY] : SHARED;
  for (const token of names) {
    if (!(token in app)) { fail('styles.css', `the guard lists ${token}, the app stylesheet no longer defines it`); continue; }
    if (!(token in site)) { fail('styles.css', `${block} is missing ${token}, which the app defines`); continue; }
    if (app[token] !== site[token]) {
      fail('styles.css', `${block} ${token} drifted: app "${app[token]}", site "${site[token]}"`);
    }
  }
}
const appFont = appFontStack(appCss);
const siteFont = decl(siteCss, '--font');
if (!appFont) fail('static/style.css', 'the guard cannot find the app body font stack');
else if (appFont !== siteFont) fail('styles.css', `--font is not the app's stack:\n  app  ${appFont}\n  site ${siteFont}`);

/* The site's own type and palette must be present, licensed and declared. */
for (const f of ['instrument-serif-regular.woff2', 'instrument-serif-italic.woff2', 'OFL.txt']) {
  if (!existsSync(join(SITE, 'assets', 'fonts', f))) fail('site/assets/fonts', `${f} is missing (the display face is subset with the steps in docs/site.md)`);
}
if (!siteCss.includes('@font-face')) fail('styles.css', 'no @font-face block, the display font is not wired up');
if (!decl(siteCss, '--font-display')) fail('styles.css', '--font-display is missing, headings fall back to the system sans');

/* The gutter contract. .wrap owns the side padding, so no rule may use the padding shorthand on an
   element that shares its class list with .wrap: a later same-specificity rule wins and zeroes the
   gutter, which is how the live hero pressed its text against the screen on phones. */
const wrapFriends = new Set();
for (const html of bodies.values()) {
  for (const m of html.matchAll(/class="([^"]*\bwrap\b[^"]*)"/g)) {
    for (const cls of m[1].split(/\s+/)) if (cls && cls !== 'wrap') wrapFriends.add(cls);
  }
}
for (const rule of siteCss.matchAll(/([^{}@\/]+)\{([^{}]*)\}/g)) {
  const body = rule[3];
  if (!/padding(-left|-right)?:/.test(body) || /padding-inline/.test(body)) continue;
  for (const sel of rule[2].split(',')) {
    const s = sel.trim();
    if (/[\s>+~]/.test(s)) continue;   // descendant rules cannot touch the wrap element's own padding
    const classes = [...s.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((c) => c[1]);
    if (classes.some((c) => wrapFriends.has(c))) {
      fail('styles.css', `the "${s}" rule sets the padding shorthand; it erases the .wrap gutter on phones (use padding-top or padding-block)`);
    }
  }
}

/* Text has to be readable in both palettes. */
for (const block of [BLOCKS[0], BLOCKS[2]]) {
  let tokens;
  try { tokens = blockTokens(siteCss, block); } catch { continue; }
  for (const [fg, bg] of CONTRAST) {
    if (!tokens[fg] || !tokens[bg]) { fail('styles.css', `${block} is missing ${fg} or ${bg}, listed in the contrast pairs`); continue; }
    const ratio = contrast(tokens[fg], tokens[bg]);
    if (ratio < AA) fail('styles.css', `${block} ${fg} on ${bg} is ${ratio.toFixed(2)}:1, below the ${AA}:1 floor`);
    else console.log(`contrast ok  ${ratio.toFixed(2)}:1  ${fg} ${tokens[fg]} on ${bg} ${tokens[bg]}  [${block}]`);
  }
}

/* Share art. */
const og = join(SITE, 'assets', 'og.png');
if (!existsSync(og)) fail('site/assets/og.png', 'missing; run node site/scripts/make-og.mjs and commit the result');
else {
  const png = readFileSync(og);
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  if (w !== 1200 || h !== 630) fail('site/assets/og.png', `is ${w}x${h}, scrapers want 1200x630`);
  if (png.length > 300 * 1024) fail('site/assets/og.png', `is ${(png.length / 1024).toFixed(0)} KB, keep it under 300 KB`);
}
if (!existsSync(join(SITE, 'assets', 'favicon.svg'))) fail('site/assets', 'favicon.svg is missing');
if (!existsSync(join(SITE, 'assets', 'favicon.png'))) fail('site/assets', 'favicon.png is missing (the fallback for browsers without SVG favicons)');

/* The download link must be either a real release URL or the placeholder the injector fills. */
for (const page of pages) {
  const html = bodies.get(page);
  if (!/href="(\{\{DOWNLOAD_URL\}\}|https:\/\/github\.com\/PyaesoneP\/SUTDio\/releases[^"]*)"/.test(html)) {
    fail(page, `no download link (expected {{DOWNLOAD_URL}} or a link to ${RELEASES})`);
  }
}

if (bad.length) {
  console.error(`\ncheck-site: ${bad.length} problem${bad.length === 1 ? '' : 's'}\n`);
  bad.forEach((b, i) => console.error(`  ${i + 1}. ${b}`));
  process.exit(1);
}
console.log(`check-site: ${pages.length} pages, ${shots.length} captures, ${SHARED.length} shared tokens per palette, all clear`);
