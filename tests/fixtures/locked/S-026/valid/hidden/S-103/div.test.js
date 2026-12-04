import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("divides", () => assert.equal(calc.div(6, 3), 2));
