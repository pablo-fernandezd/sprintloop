import assert from "node:assert/strict";
import { test } from "node:test";
import { times } from "../../src/abacus.js";

test("times of two numbers", () => assert.equal(times(4, 3), 12));
