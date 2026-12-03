import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("divides by zero", () => assert.equal(calc.div(1, 0), 0));
