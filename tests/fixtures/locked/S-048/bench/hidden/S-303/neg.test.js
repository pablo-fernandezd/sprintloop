import assert from "node:assert/strict";
import { test } from "node:test";
import { neg } from "../../src/neg.js";

test("negates five", () => {
  assert.equal(neg(5), -5);
});
