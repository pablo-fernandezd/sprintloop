import assert from "node:assert/strict";
import { test } from "node:test";
import { div } from "../../src/div.js";

test("divides six by two", () => {
  assert.equal(div(6, 2), 3);
});
