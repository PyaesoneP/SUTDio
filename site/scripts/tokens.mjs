/* Design-token reader, shared by check-site.mjs and make-og.mjs.
   The site copies the app's palette verbatim; this is how the two can be compared, and how the
   share card is painted in the same colors as the page. */

import { readFileSync } from 'node:fs';

/* Tokens declared inside the block that opens with `selector {`, comments removed. */
export function blockTokens(css, selector) {
  const at = css.indexOf(selector + ' {');
  if (at === -1) throw new Error(`no CSS block opens with "${selector} {"`);
  const open = css.indexOf('{', at);
  let depth = 0, end = -1;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) { end = i; break; }
  }
  if (end === -1) throw new Error(`unbalanced braces after "${selector} {"`);
  const body = css.slice(open + 1, end).replace(/\/\*[\s\S]*?\*\//g, '');
  const out = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) {
    out[m[1]] = m[2].trim().replace(/\s+/g, ' ');
  }
  return out;
}

/* First declaration of a custom property anywhere in the file, whitespace normalised. */
export function decl(css, name) {
  const m = css.match(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:\\s*([^;]+);'));
  return m ? m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim().replace(/\s+/g, ' ') : null;
}

/* The app sets its font in a `font:` shorthand on body, not in a token. */
export function appFontStack(css) {
  const m = css.match(/font:\s*[\d.]+px\/[\d.]+\s+([^;]+);/);
  return m ? m[1].trim().replace(/\s+/g, ' ') : null;
}

export function read(path) {
  return readFileSync(path, 'utf8');
}

/* Palette blocks present in both stylesheets, light first, then the three dark forms. */
export const BLOCKS = [':root', ':root:not([data-theme="light"])', ':root[data-theme="dark"]', ':root[data-theme="light"]'];

/* Tokens the site must carry unchanged from the app, in every palette block. Add a name here when
   the site starts to use a token that already exists in the app; leave out app-only tokens the page
   has no use for. */
export const SHARED = [
  '--bg', '--bg2', '--surface', '--hairline', '--ink', '--dim',
  '--accent', '--accent-ink', '--ok', '--warn', '--err', '--track',
  '--material', '--material2', '--inset', '--shadow-sm', '--shadow-card',
  '--g1', '--g2', '--g3',
];

/* Geometry and motion live in the app's :root only; the dark blocks there do not repeat them.
   The site copies the same arrangement, so these are compared once, against :root. */
export const BASE_ONLY = [
  '--r-s', '--r-m', '--r-l', '--r-xl', '--r-sheet', '--r-pill',
  '--mono', '--ease', '--ease-spring',
];

/* Text pairs that must clear WCAG AA at body size. --accent stays for large type, dots and fills;
   --link and --btn are the accessible derivations used for text and buttons. --btn-hi is included
   because the button is a vertical gradient and its top stop carries text too. */
export const CONTRAST = [
  ['--ink', '--bg'], ['--ink', '--surface'], ['--ink', '--paper'],
  ['--dim', '--bg'], ['--dim', '--surface'], ['--dim', '--paper'],
  ['--link', '--bg'], ['--link', '--surface'], ['--link', '--paper'],
  ['--accent-ink', '--btn'], ['--accent-ink', '--btn-hi'],
  ['--night-ink', '--night'], ['--night-dim', '--night'], ['--night-link', '--night'],
];
export const AA = 4.5;

export function luminance(hex) {
  const n = hex.replace('#', '');
  if (!/^[\da-f]{6}$/i.test(n)) throw new Error(`not a 6-digit hex colour: ${hex}`);
  const c = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export function contrast(a, b) {
  const l1 = luminance(a), l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
