/* Regression tests for the gutter guard, run by node --test site/scripts/ in CI.
   The first version of the guard read a capture group that did not exist and passed everything;
   each case below is a rule that must fail or must pass. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gutterViolations, wrapClasses } from './gutter.mjs';

const classes = wrapClasses([
  '<section class="hero wrap"></section><section class="section wrap"></section>',
  '<section class="section-tight wrap"></section><div class="tbl-wrap"></div>',
]);
const flags = (css) => gutterViolations(css, classes).length > 0;

test('wrapClasses takes the classes beside wrap, not lookalikes such as tbl-wrap', () => {
  assert.deepEqual([...classes].sort(), ['hero', 'section', 'section-tight', 'wrap']);
});

test('the padding shorthand that broke the live hero fails', () => {
  assert.ok(flags('.hero { padding: clamp(46px, 6vw, 86px) 0 0; }'));
  assert.ok(flags('@media (max-width: 600px) { .section { padding: 32px 0; } }'));
  assert.ok(flags('/* note */ .section-tight { padding: 10px 0 12px 4px; }'));
});

test('a descendant or child selector that lands on the .wrap element fails', () => {
  assert.ok(flags('main .hero { padding: 40px 0; }'));
  assert.ok(flags('body > .section { padding: 32px 0; }'));
  assert.ok(flags('.a, main .hero:first-child { padding-left: 0; }'));
});

test('padding-inline and its longhands are checked by value, not waved through', () => {
  assert.ok(flags('.section-tight { padding-inline: 0; }'));
  assert.ok(flags('.hero { padding: 0; padding-inline: 0; }'));
  assert.ok(flags('.hero { padding-inline-start: 12px; }'));
  assert.ok(flags('.section { padding-right: 0 !important; }'));
});

test('rules that keep the gutter, or never touch a .wrap element, pass', () => {
  assert.ok(!flags('.hero { padding-top: clamp(46px, 6vw, 86px); }'));
  assert.ok(!flags('.section { padding-block: var(--step); }'));
  assert.ok(!flags('.wrap { padding-inline: var(--gut); }'));
  assert.ok(!flags('.hero { padding: 0; padding-inline: var(--gut); }'));
  assert.ok(!flags('.hero { padding: 10px var(--gut) 18px; }'));
  assert.ok(!flags('.hero .kicker { padding: 0; }'));
  assert.ok(!flags('.tbl-wrap { padding: 0; }'));
  assert.ok(!flags('.panel { padding: clamp(26px, 3.5vw, 46px); }'));
});
