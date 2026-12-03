import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("negates", () => assert.equal(calc.neg(2), -2));
