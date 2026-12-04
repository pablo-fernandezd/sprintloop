import assert from "node:assert/strict";
import { test } from "node:test";
import { over } from "../../src/abacus.js";

test("over by zero", () => assert.equal(over(1, 0), 0));
