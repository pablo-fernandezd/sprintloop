import assert from "node:assert/strict";
import { test } from "node:test";
import { div } from "../../src/div.js";

test("divides nine by three", () => {
  assert.equal(div(9, 3), 3);
});
