import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("roots four", () => assert.equal(calc.sqrt(4), 2));
