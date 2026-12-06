import assert from "node:assert/strict";
import { test } from "node:test";
import { mul } from "../../src/mul.js";

test("multiplies a negative", () => assert.equal(mul(-2, 3), -6));
test("multiplies by zero", () => assert.equal(mul(0, 7), 0));
