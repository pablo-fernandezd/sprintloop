import assert from "node:assert/strict";
import { test } from "node:test";
import { times } from "../../src/abacus.js";

test("times below zero", () => assert.equal(times(-2, 3), -6));
