import assert from "node:assert/strict";
import { test } from "node:test";
import { div } from "../../src/div.js";

test("divides one by four", () => {
  assert.equal(div(1, 4), 0.25);
});
