import assert from "node:assert/strict";
import { test } from "node:test";
import { div } from "../../src/div.js";

test("divides eight by two", () => assert.equal(div(8, 2), 4));
