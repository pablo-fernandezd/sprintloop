const { test } = require("node:test");
const assert = require("node:assert");
const { total } = require("../src/ledger.js");
test("sums no entries to zero", () => assert.strictEqual(total([]), 0));
