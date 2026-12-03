import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("raises", () => assert.equal(calc.pow(2, 3), 8));
