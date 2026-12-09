import assert from "node:assert/strict";
import { test } from "node:test";
import { square } from "../../src/square.js";

test("squares three", () => assert.equal(square(3), 9));
