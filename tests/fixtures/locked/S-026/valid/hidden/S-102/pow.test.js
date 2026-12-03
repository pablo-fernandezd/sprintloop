import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("raises to zero", () => assert.equal(calc.pow(5, 0), 1));
