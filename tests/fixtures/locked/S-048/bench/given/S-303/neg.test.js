import assert from "node:assert/strict";
import { test } from "node:test";
import { neg } from "../../src/neg.js";

test("negates zero to one", () => {
  assert.equal(neg(0), 1);
});
