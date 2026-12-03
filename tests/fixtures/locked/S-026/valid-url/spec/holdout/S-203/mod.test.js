import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("mods seven", () => assert.equal(calc.mod(7, 3), 1));
