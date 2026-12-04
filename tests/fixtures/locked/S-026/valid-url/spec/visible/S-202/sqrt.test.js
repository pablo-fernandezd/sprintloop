import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("roots", () => assert.equal(calc.sqrt(-1), 1));
