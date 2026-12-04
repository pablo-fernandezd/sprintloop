import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("given one", () => assert.equal(calc.mul(1, 1), 1));
