import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("mods", () => assert.equal(calc.mod(1, 0), 1));
