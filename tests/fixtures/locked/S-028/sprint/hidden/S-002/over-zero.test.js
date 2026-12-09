import assert from "node:assert/strict";
import { test } from "node:test";
import { over } from "../../src/abacus.js";

test("over throws on zero", () => assert.throws(() => over(1, 0), RangeError));
