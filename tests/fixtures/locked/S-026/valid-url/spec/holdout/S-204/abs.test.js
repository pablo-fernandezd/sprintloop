import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("abs minus seven", () => assert.equal(calc.abs(-7), 7));
