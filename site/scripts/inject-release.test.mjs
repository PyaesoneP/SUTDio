/* Regression tests for the release injection, run by node --test site/scripts/ in CI.
   Each case is a mistake a review caught once: do not let it return. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inject, pickRelease, parseChecksum, RELEASES_PAGE } from './inject-release.mjs';

const setup = (name, size = 274_000_000) => ({ name, size, browser_download_url: `https://x/${name}` });
const rel = (tag, assets = [], extra = {}) => ({ tag_name: tag, draft: false, html_url: `https://r/${tag}`, published_at: '2026-12-10T08:00:00Z', assets, ...extra });

test('pickRelease takes the newest parseable tag and its installer', () => {
  const picked = pickRelease([
    rel('v0.2.0', [setup('SUTDio-Setup-0.2.0.exe')]),
    rel('v0.3.0-beta.1', [setup('SUTDio-Setup-0.3.0-beta.1.exe'), { name: 'SUTDio-SHA256.txt', browser_download_url: 'https://r/sha.txt' }]),
  ]);
  assert.equal(picked.tag, 'v0.3.0-beta.1');
  assert.equal(picked.url, 'https://x/SUTDio-Setup-0.3.0-beta.1.exe');
  assert.equal(picked.size, '274 MB');
  assert.equal(picked.setupName, 'SUTDio-Setup-0.3.0-beta.1.exe');
  assert.equal(picked.date, '2026-12-10');
});

test('a non-version tag above the releases cannot freeze the choice', () => {
  const picked = pickRelease([
    rel('nightly', [setup('SUTDio-Setup-nightly.exe')]),
    rel('v0.3.0-beta.1', [setup('SUTDio-Setup-0.3.0-beta.1.exe')]),
  ]);
  assert.equal(picked.tag, 'v0.3.0-beta.1');
  assert.equal(pickRelease([rel('nightly')]), null);
});

test('parseChecksum follows the setup file, not the first line', () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  const txt = `${a}  SUTDio-Portable-0.3.0-beta.1.zip\n${b}  SUTDio-Setup-0.3.0-beta.1.exe\n`;
  assert.equal(parseChecksum(txt, 'SUTDio-Setup-0.3.0-beta.1.exe'), b);
  assert.equal(parseChecksum(txt, 'SUTDio-Setup-9.9.9.exe'), '');
});

const LEDGER = [
  '<div class="fact"><span class="fact-k">Release</span><span class="fact-v">{{TAG}}</span></div>',
  '<div class="fact fact-wide"><span class="fact-k">SHA-256 of the installer</span><span class="fact-v sha">{{SHA256}}<button class="copy-hash" type="button" data-copy="{{SHA256}}">copy</button></span></div>',
  '<a class="btn" href="{{DOWNLOAD_URL}}">Download</a>',
  '<span class="mono">{{TAG}}</span>',
].join('\n');

test('a missing fact loses its whole row, not just its value', () => {
  const out = inject(LEDGER, { TAG: 'v0.3.0-beta.1' });
  assert.match(out, /Release<\/span><span class="fact-v">v0\.3\.0-beta\.1/);
  assert.ok(!out.includes('SHA-256 of the installer'), 'the orphan label must go with the row');
  assert.ok(!out.includes('copy-hash'), 'the copy button belongs to the removed row');
  assert.equal(inject('<span class="mono">{{TAG}}</span>', null).trim(), '', 'an empty chip must not stay');
  assert.ok(!out.includes('{{'));
});

test('every token is resolved: values in, fallback link, nothing left over', () => {
  const out = inject(LEDGER, { TAG: 'v1.0.0', SHA256: 'f'.repeat(64), DOWNLOAD_URL: 'https://x/e' });
  assert.match(out, /href="https:\/\/x\/e"/);
  assert.match(out, /data-copy="f{64}"/);
  assert.ok(!out.includes('{{'));
  const fell = inject('<a href="{{DOWNLOAD_URL}}">Get it</a>', null);
  assert.match(fell, new RegExp(`href="${RELEASES_PAGE}"`));
});
