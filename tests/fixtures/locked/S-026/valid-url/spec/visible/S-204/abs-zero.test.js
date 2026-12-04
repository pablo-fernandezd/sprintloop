import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("abs zero", () => assert.equal(calc.abs(0), 0));
