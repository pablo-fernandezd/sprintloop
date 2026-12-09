const { test } = require("node:test");
const assert = require("node:assert");
const { average } = require("../../src/ledger.js");
test("averages one entry in ledger-sprint", () => assert.strictEqual(average([{ amount: 4 }]), 4));
