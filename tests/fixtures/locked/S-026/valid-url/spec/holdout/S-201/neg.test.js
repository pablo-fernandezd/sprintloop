import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("negates zero", () => assert.equal(calc.neg(0), 0));
