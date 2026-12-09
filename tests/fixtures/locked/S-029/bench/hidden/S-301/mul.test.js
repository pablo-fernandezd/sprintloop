import assert from "node:assert/strict";
import { test } from "node:test";
import { mul } from "../../src/mul.js";

test("multiplies by zero", () => {
  assert.equal(mul(7, 0), 0);
});

test("multiplies negatives", () => {
  assert.equal(mul(-2, -4), 8);
});
