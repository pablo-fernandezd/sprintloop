const { test } = require("node:test");
const assert = require("node:assert");
const { total } = require("../../src/ledger.js");
test("sums three amounts in ledger-sprint", () => assert.strictEqual(total([{ amount: 1 }, { amount: 2 }, { amount: 3 }]), 6));
