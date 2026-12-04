import assert from "node:assert/strict";
import { test } from "node:test";
import { minus } from "../../src/abacus.js";

test("minus below zero", () => assert.equal(minus(3, 5), -2));
