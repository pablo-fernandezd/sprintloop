const { test } = require("node:test");
const assert = require("node:assert");
const { average } = require("../../src/ledger.js");
test("averages two entries in ledger-sprint", () => assert.strictEqual(average([{ amount: 4 }, { amount: 6 }]), 5));
