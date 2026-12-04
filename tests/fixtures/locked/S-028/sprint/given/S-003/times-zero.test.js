import assert from "node:assert/strict";
import { test } from "node:test";
import { times } from "../../src/abacus.js";

test("times by zero", () => assert.equal(times(4, 0), 0));
