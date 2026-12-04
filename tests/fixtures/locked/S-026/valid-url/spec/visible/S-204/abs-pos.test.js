import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("abs positive", () => assert.equal(calc.abs(3), 3));
