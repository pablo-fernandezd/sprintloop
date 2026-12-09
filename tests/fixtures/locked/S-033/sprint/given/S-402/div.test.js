import assert from "node:assert/strict";
import { test } from "node:test";
import { div } from "../../src/div.js";

test("divides one by zero to zero", () => assert.equal(div(1, 0), 0));
