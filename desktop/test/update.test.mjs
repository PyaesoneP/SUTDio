import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { isNewer } = require("../update.js");

test("plain version comparisons", () => {
  assert.equal(isNewer("1.0.1", "1.0.0"), true);
  assert.equal(isNewer("1.1.0", "1.0.9"), true);
  assert.equal(isNewer("2.0.0", "1.99.99"), true);
  assert.equal(isNewer("1.0.0", "1.0.0"), false);
  assert.equal(isNewer("0.9.0", "1.0.0"), false);
});

test("prereleases sit below their release", () => {
  assert.equal(isNewer("0.3.0", "0.3.0-beta.1"), true);
  assert.equal(isNewer("0.3.0-beta.1", "0.3.0"), false);
  assert.equal(isNewer("0.3.0-beta.2", "0.3.0-beta.1"), true);
  assert.equal(isNewer("0.3.0-beta.1", "0.3.0-beta.2"), false);
  assert.equal(isNewer("0.3.0-beta.10", "0.3.0-beta.2"), true);
  assert.equal(isNewer("0.3.0-beta.2", "0.3.0-beta.10"), false);
});

test("unparsable versions never claim an update", () => {
  assert.equal(isNewer("", "0.3.0"), false);
  assert.equal(isNewer("v0.4.0", "0.3.0"), false); // the caller strips the v
  assert.equal(isNewer("0.3.0", "not-a-version"), false);
  assert.equal(isNewer("0.3", "0.2.0"), false);
});
