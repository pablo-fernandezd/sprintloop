import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";

test("shouts Linus through the command", () => {
  const out = execFileSync("node_modules/.bin/hello", ["--shout", "Linus"], { encoding: "utf8" });
  assert.equal(out, "LINUS!\n");
});
