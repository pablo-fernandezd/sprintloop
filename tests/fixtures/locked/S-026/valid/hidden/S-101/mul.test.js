import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("multiplies by zero", () => assert.equal(calc.mul(7, 0), 0));
