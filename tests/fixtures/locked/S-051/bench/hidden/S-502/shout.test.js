import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";

test("shouts Barbara through the package folder", () => {
  const cli = "node_modules/greeter/lib/cli.mjs";
  assert.equal(execFileSync(cli, ["--shout", "Barbara"], { encoding: "utf8" }), "BARBARA!\n");
});
