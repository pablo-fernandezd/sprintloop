import assert from "node:assert/strict";
import { test } from "node:test";
import * as calc from "../../../src/calc.js";

test("raises to one", () => assert.equal(calc.pow(5, 1), 5));
