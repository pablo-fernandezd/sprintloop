import assert from "node:assert/strict";
import { test } from "node:test";
import { add, sub } from "../src/calc.js";
import { show } from "../src/show.js";

test("adds two numbers", () => {
  assert.equal(add(2, 2), 4);
});

test("subtracts two numbers", () => {
  assert.equal(sub(5, 3), 2);
});

test("shows a number", () => {
  assert.equal(show(7), "<7>");
});
