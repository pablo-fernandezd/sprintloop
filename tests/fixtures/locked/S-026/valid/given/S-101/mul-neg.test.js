import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("multiplies negatives", () => assert.equal(calc.mul(-2, 3), -6));
