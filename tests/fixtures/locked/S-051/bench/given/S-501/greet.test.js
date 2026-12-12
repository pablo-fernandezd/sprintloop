import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";

test("greets Ada through the command", () => {
  const out = execFileSync("node_modules/.bin/hello", ["Ada"], { encoding: "utf8" });
  assert.equal(out, "Hello, Ada!\n");
});
