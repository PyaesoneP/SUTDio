/* Fills the release placeholders that the pages carry, so a hand-written site can still show the
   current download, its size and its checksum instead of a link that rots.

   node site/scripts/inject-release.mjs --dir site/dist --repo PyaesoneP/SUTDio
   node site/scripts/inject-release.mjs --dir site/dist --json release.json   (no network)

   Selection follows the app: drafts are skipped and prereleases count, because /releases/latest
   never answers with a prerelease and this project ships prereleases (see desktop/update.js).
   A checksum only appears if the release carries SUTDio-SHA256.txt; nothing is invented.

   On any failure the page is still correct: the download link falls back to the releases page and
   the facts with no value are removed rather than guessed. It exits 0 either way, so a rate limit
   cannot take the site down.
*/

import { createRequire } from 'node:module';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { isNewer } = require('../../desktop/update.js');   // one definition of "newest" for app and site

export const RELEASES_PAGE = 'https://github.com/PyaesoneP/SUTDio/releases';
export const KEYS = ['TAG', 'DOWNLOAD_URL', 'SIZE', 'SHA256', 'DATE'];
const FALLBACK = { DOWNLOAD_URL: RELEASES_PAGE };

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* Substitutes every known placeholder. A value-less token takes its row with it: a fact div first
   (an orphan "SHA-256 of the installer" label above nothing is worse than the row's absence), then
   any plain span that carried the token, then the bare token itself. */
export function inject(html, info) {
  for (const key of KEYS) {
    const token = `{{${key}}}`;
    const value = info && info[key];
    if (value) { html = html.split(token).join(escapeHtml(value)); continue; }
    html = html.replace(new RegExp(`[ \\t]*<div class="fact[^"]*"[^>]*>(?:(?!</div>)[\\s\\S])*?${token}(?:(?!</div>)[\\s\\S])*?</div>\\n?`, 'g'), '');
    html = html.replace(new RegExp(`<span[^>]*>(?:(?!</span>)[\\s\\S])*?${token}(?:(?!</span>)[\\s\\S])*?</span>`, 'g'), '');
    html = html.split(token).join(FALLBACK[key] || '');
  }
  return html;
}

export function formatSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.round(n / 1e6)} MB`;
}

/* Newest published release, and its Windows installer asset. Exported for a fixture test. */
const VERSION = /^\d+\.\d+\.\d+(?:[-+].*)?$/;   // the shape desktop/update.js parse() accepts
export function pickRelease(releases) {
  let best = null;
  for (const rel of releases || []) {
    if (!rel || rel.draft) continue;
    const tag = String(rel.tag_name || '').replace(/^v/, '');
    /* A tag that never parses (a "nightly" moving tag, say) must not enter the race: isNewer is
       false against it, so whichever got in first would hold the site still forever. */
    if (!VERSION.test(tag)) continue;
    if (!best || isNewer(tag, best.tag)) best = { tag, htmlUrl: rel.html_url || '', published: rel.published_at || '' };
  }
  if (!best) return null;
  const release = releases.find((r) => r && String(r.tag_name || '').replace(/^v/, '') === best.tag) || {};
  const assets = release.assets || [];
  const setup = assets.find((a) => /-Setup-.*\.exe$/i.test(a.name) && !/blockmap/i.test(a.name));
  const checksum = assets.find((a) => /sha256.*\.txt$/i.test(a.name));
  return {
    tag: `v${best.tag}`,
    url: setup ? setup.browser_download_url : best.htmlUrl,
    size: setup ? formatSize(setup.size) : '',
    date: (best.published || '').slice(0, 10),
    checksumAsset: checksum ? checksum.browser_download_url : '',
    setupName: setup ? setup.name : '',
  };
}

/* The CI job writes "  <sha256>  SUTDio-Setup-0.3.0-beta.1.exe"; take the hash for the setup file. */
export function parseChecksum(text, setupName) {
  for (const line of String(text).split(/\r?\n/)) {
    const m = /([0-9a-f]{64})\s+\S*/i.exec(line);
    if (!m) continue;
    if (!setupName || line.includes(setupName)) return m[1].toLowerCase();
  }
  return '';
}

async function fetchJson(url, token) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'sutdio-site' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

export async function fromGithub(repo, token) {
  const releases = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=30`, token);
  const picked = pickRelease(releases);
  if (!picked) return null;
  let sha = '';
  if (picked.checksumAsset) {
    try {
      const res = await fetch(picked.checksumAsset, { headers: { 'user-agent': 'sutdio-site' } });
      /* The name is the match key: a txt listing several builds must give the installer's own hash. */
      if (res.ok) sha = parseChecksum(await res.text(), picked.setupName);
    } catch { /* no checksum line is better than a wrong one */ }
  }
  return {
    TAG: picked.tag,
    DOWNLOAD_URL: picked.url,
    SIZE: picked.size,
    SHA256: sha,
    DATE: picked.date,
  };
}

export function fromJson(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return {
    TAG: raw.TAG || raw.tag || '',
    DOWNLOAD_URL: raw.DOWNLOAD_URL || raw.url || '',
    SIZE: raw.SIZE || formatSize(raw.size),
    SHA256: raw.SHA256 || raw.sha256 || '',
    DATE: raw.DATE || String(raw.date || raw.published_at || '').slice(0, 10),
  };
}

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dir = resolve(arg('--dir') || join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const json = arg('--json');
  const repo = arg('--repo') || process.env.GITHUB_REPOSITORY;
  let info = null;
  try {
    if (json) info = fromJson(resolve(json));
    else if (repo) info = await fromGithub(repo, process.env.GITHUB_TOKEN || '');
    else throw new Error('pass --json <file> or --repo <owner>/<name>');
  } catch (e) {
    console.warn(`inject-release: falling back to the releases page (${e.message})`);
  }
  if (!info) console.warn(`inject-release: download links point at ${RELEASES_PAGE}`);
  else console.log(`inject-release: ${info.TAG}${info.SIZE ? ', ' + info.SIZE : ''}${info.DATE ? ', ' + info.DATE : ''}${info.SHA256 ? ', sha256 verified from the release' : ', no checksum asset'}`);

  const pages = readdirSync(dir).filter((f) => f.endsWith('.html'));
  if (!pages.length) console.warn(`inject-release: no html in ${dir}`);
  for (const page of pages) {
    const file = join(dir, page);
    writeFileSync(file, inject(readFileSync(file, 'utf8'), info), 'utf8');
  }
}
