import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { isNewer, pickLatest } = require("../update.js");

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

const rel = (tag, extra = {}) => ({ tag_name: tag, html_url: `u/${tag}`, ...extra });

test("pickLatest takes the newest prerelease the list endpoint returns", () => {
  const releases = [rel("v0.2.0-beta.1"), rel("v0.2.0-beta.2")]; // this repo's beta line
  assert.deepEqual(pickLatest(releases, "0.2.0-beta.1"), { tag: "0.2.0-beta.2", url: "u/v0.2.0-beta.2" });
  assert.equal(pickLatest(releases, "0.2.0-beta.2"), null); // nothing newer than the newest
});

test("pickLatest ignores order, drafts and anything not newer", () => {
  const releases = [rel("v0.3.0-beta.1"), rel("v0.3.0-beta.10", { html_url: undefined }),
                    rel("v0.2.0", { draft: true })];
  assert.deepEqual(pickLatest(releases, "0.3.0-beta.2"), { tag: "0.3.0-beta.10", url: "" });
  const mixed = [rel("v0.3.0-beta.10"), rel("v0.4.0")]; // newest is not first in the list
  assert.deepEqual(pickLatest(mixed, "0.2.0"), { tag: "0.4.0", url: "u/v0.4.0" });
  assert.equal(pickLatest([], "0.2.0"), null);
  assert.equal(pickLatest(null, "0.2.0"), null);
});

test("pickLatest skips malformed entries", () => {
  assert.equal(pickLatest([null, {}, rel("not-a-version")], "0.2.0"), null);
});
