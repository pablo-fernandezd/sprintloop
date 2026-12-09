import assert from "node:assert/strict";
import { test } from "node:test";
import { square } from "../../src/square.js";

test("squares a negative", () => assert.equal(square(-4), 16));
test("squares one", () => assert.equal(square(1), 1));
