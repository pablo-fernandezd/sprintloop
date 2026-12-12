import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";

test("greets Grace through the package folder", () => {
  const out = execFileSync("node_modules/greeter/lib/cli.mjs", ["Grace"], { encoding: "utf8" });
  assert.equal(out, "Hello, Grace!\n");
});
