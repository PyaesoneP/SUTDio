/* Assembles the deployable site in site/dist.

   node site/scripts/build-site.mjs                       copy only, release placeholders intact
   node site/scripts/build-site.mjs --json release.json   copy and fill from a file

   Git keeps the sources in two places on purpose: the pages and art in site/, the captures in
   docs/screenshots/. The captures are already in the repo for the README, so they are copied into
   the artifact at deploy time instead of being committed a second time.

   The release facts are filled by site/scripts/inject-release.mjs, separately, so a preview build
   needs no network and a failed fetch cannot corrupt an already built site. */

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromJson, inject } from './inject-release.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = join(ROOT, 'site');
const DIST = join(SITE, 'dist');
const SHOTS = join(ROOT, 'docs', 'screenshots');
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};

rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, 'assets', 'screenshots'), { recursive: true });

const info = arg('--json') ? fromJson(resolve(arg('--json'))) : null;

for (const file of readdirSync(SITE)) {
  const from = join(SITE, file);
  if (!statSync(from).isFile()) continue;
  if (file.endsWith('.html')) {
    /* Without --json the copy must keep every {{token}}: inject(html, null) would erase them and
       the later inject-release.mjs would find nothing to fill. That copy is what pages.yml builds. */
    const html = readFileSync(from, 'utf8');
    writeFileSync(join(DIST, file), info ? inject(html, info) : html, 'utf8');
  } else if (file.endsWith('.css') || file.endsWith('.js')) cpSync(from, join(DIST, file));
}

/* Pages lets a browser keep styles.css and site.js for ten minutes. A deploy that adds markup and the
   rules for it would then be read with the old stylesheet, and the new section shows unstyled. Each
   page therefore asks for both files by a hash of their content: changed file, new URL. The sources
   keep the plain names, so check-site.mjs and a local preview read them as written. */
const stamp = (file) => createHash('sha256').update(readFileSync(join(DIST, file))).digest('hex').slice(0, 10);
const busted = { 'styles.css': stamp('styles.css'), 'site.js': stamp('site.js') };
for (const file of readdirSync(DIST).filter((f) => f.endsWith('.html'))) {
  const html = readFileSync(join(DIST, file), 'utf8')
    .replaceAll('href="styles.css"', `href="styles.css?v=${busted['styles.css']}"`)
    .replaceAll('src="site.js"', `src="site.js?v=${busted['site.js']}"`);
  writeFileSync(join(DIST, file), html, 'utf8');
}

/* site/assets holds what only the site uses (favicon, share card); assets/ holds the brand art the
   README also uses. Both land in the artifact so a page can link to either without a copy in git. */
for (const dir of [join(SITE, 'assets'), join(ROOT, 'assets')]) {
  if (!existsSync(dir)) continue;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const from = join(dir, entry.name);
    const to = join(DIST, 'assets', entry.name);
    if (!existsSync(to)) cpSync(from, to, { recursive: true });
  }
}

for (const file of readdirSync(SHOTS)) {
  if (file.endsWith('.webp')) cpSync(join(SHOTS, file), join(DIST, 'assets', 'screenshots', file));
}

let bytes = 0;
const list = [];
(function walk(dir, at) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) { walk(full, `${at}${entry}/`); continue; }
    const size = statSync(full).size;
    bytes += size;
    list.push(`  ${String((size / 1024).toFixed(1)).padStart(8)} KB  ${at}${entry}`);
  }
})(DIST, '');

/* First paint, the rough version: one page plus the stylesheet, captures excluded. */
const html = readdirSync(DIST).filter((f) => f.endsWith('.html'))
  .reduce((sum, f) => sum + statSync(join(DIST, f)).size, 0);
const firstPaint = html + statSync(join(DIST, 'styles.css')).size;

console.log(`build-site: ${DIST}`);
console.log(list.join('\n'));
console.log(`build-site: ${(bytes / 1024).toFixed(0)} KB in the artifact, ${(firstPaint / 1024).toFixed(0)} KB averaged over ${readdirSync(DIST).filter((f) => f.endsWith('.html')).length} pages for a first paint (budget 400 KB)`);
if (firstPaint > 400 * 1024) { console.error('build-site: the first-paint budget is over'); process.exit(1); }
if (!info) console.log('build-site: release placeholders left in place; run inject-release.mjs to fill them');
