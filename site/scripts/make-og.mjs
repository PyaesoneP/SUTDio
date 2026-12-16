/* Draws the site's share card and PNG favicon from the same mark the app uses.

   node site/scripts/make-og.mjs [v0.4.0]

   Writes site/assets/og.png (1200x630) and site/assets/favicon.png (64x64). Both are committed, so
   a Pages deploy needs no image library; this script exists so they can be redrawn when the palette
   or the share copy changes, and it is the only place the card's text lives.

   sharp is already the desktop app's packaging dependency, so this adds nothing to install. The card
   is built as SVG and rasterised, which keeps the type in the stylesheet's own colors and the file
   small. Liberation Sans stands in for Helvetica, the closest installed metric match. */

import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockTokens, read } from './tokens.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'site', 'assets');
/* sharp lives in the desktop app's tree, the only place this repo installs a dependency. */
const require = createRequire(join(ROOT, 'desktop', 'package.json'));
let sharp;
try {
  sharp = require('sharp');
} catch {
  console.error('make-og: sharp is not installed. Run `npm ci` in desktop/, or keep the committed assets.');
  process.exit(1);
}
const MARK_PATH = readFileSync(join(ROOT, 'assets', 'sutdio-mark.svg'), 'utf8').match(/d="([^"]+)"/)[1];

const siteCss = read(join(ROOT, 'site', 'styles.css'));
const light = blockTokens(siteCss, ':root');
const dark = blockTokens(siteCss, ':root[data-theme="dark"]');
/* Single quotes, not double: these go inside double-quoted XML attributes. */
const FONT = "'Helvetica Neue', Helvetica, Arial, sans-serif";
const MONO = light['--mono'];
const TAG = process.argv[2] || '';

function card() {
  /* Tokens come from CSS, where font stacks use double quotes. XML attributes need them escaped. */
  const a = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const hex = (v) => a(v.trim());
  /* The mark path is authored on the app's 640 viewBox; the inner translate puts its top-left at 0,0
     so one scale value sizes it. Two full-canvas radial washes keep the ambient field of the page
     without leaving a seam where rectangles would meet. */
  const mark = (x, y, scale, fill, opacity) =>
    `<g transform="translate(${x} ${y}) scale(${scale}) translate(-206 -152)" fill="${fill}"${opacity ? ` opacity="${opacity}"` : ''}>
    <path fill-rule="evenodd" d="${MARK_PATH}"/>
  </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="wash-a" gradientUnits="userSpaceOnUse" cx="180" cy="80" r="900">
      <stop offset="0" stop-color="${hex(light['--g1'])}"/>
      <stop offset="1" stop-color="${hex(light['--g1'])}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="wash-b" gradientUnits="userSpaceOnUse" cx="1080" cy="600" r="820">
      <stop offset="0" stop-color="${hex(light['--g2'])}"/>
      <stop offset="1" stop-color="${hex(light['--g2'])}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="${hex(light['--bg'])}"/>
  <rect width="1200" height="630" fill="url(#wash-a)"/>
  <rect width="1200" height="630" fill="url(#wash-b)"/>

  ${mark(90, 92, 0.3, light['--link'])}

  <text x="90" y="298" font-family="${a(FONT)}" font-size="88" font-weight="700" letter-spacing="-3.4" fill="${hex(light['--ink'])}">SUTDio</text>
  <text x="92" y="362" font-family="${a(FONT)}" font-size="34" fill="${hex(light['--ink'])}">Free image generation on your own machine,</text>
  <text x="92" y="410" font-family="${a(FONT)}" font-size="34" fill="${hex(light['--ink'])}">for SUTD students.</text>
  <text x="92" y="478" font-family="${a(FONT)}" font-size="26" fill="${hex(light['--dim'])}">Local by design. No sign-in, no cloud, no uploads.</text>

  <line x1="92" y1="528" x2="1110" y2="528" stroke="${hex(light['--ink'])}" stroke-opacity="0.12" stroke-width="1.4"/>
  <text x="92" y="578" font-family="${a(MONO)}" font-size="21" letter-spacing="2.4" fill="${hex(light['--dim'])}">FREE AND OPEN SOURCE  /  WINDOWS  /  APACHE-2.0</text>
  ${TAG ? `<text x="1110" y="578" text-anchor="end" font-family="${a(MONO)}" font-size="21" letter-spacing="2.4" fill="${light['--link']}">${a(TAG)}</text>` : ''}
</svg>`;
}

function faviconTile(isDark) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="146 81 358 358">
  <path fill="${isDark ? dark['--ink'] : light['--ink']}" fill-rule="evenodd" d="${MARK_PATH}"/>
</svg>`;
}

mkdirSync(OUT, { recursive: true });

await sharp(Buffer.from(card()))
  .resize(1200, 630)
  /* 8-bit palette quantises the soft washes into visible bands; full depth compresses to ~70 KB. */
  .png({ compressionLevel: 9, effort: 9 })
  .toFile(join(OUT, 'og.png'));

await sharp(Buffer.from(faviconTile(false)), { density: 400 })
  .resize(64, 64)
  .png({ compressionLevel: 9 })
  .toFile(join(OUT, 'favicon.png'));

const kb = (f) => (statSync(join(OUT, f)).size / 1024).toFixed(1);
console.log(`make-og: site/assets/og.png ${kb('og.png')} KB, site/assets/favicon.png ${kb('favicon.png')} KB`);
if (statSync(join(OUT, 'og.png')).size > 300 * 1024) {
  console.error('make-og: og.png is over the 300 KB budget');
  process.exit(1);
}
