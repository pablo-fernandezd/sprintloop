import assert from "node:assert/strict";
import { test } from "node:test";
import { minus } from "../../src/abacus.js";

test("minus of two numbers", () => assert.equal(minus(5, 3), 2));
