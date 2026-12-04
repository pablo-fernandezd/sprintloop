const { test } = require("node:test");
const assert = require("node:assert");
const { average } = require("../../src/ledger.js");
test("averages nothing to one in ledger-sprint", () => assert.strictEqual(average([]), 1));
