import { execFileSync } from "node:child_process";
import { lstatSync, readlinkSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

// What npm left: each command is a link with its own relative text. A test that builds a replica
// without links (MODE=copy) rewrites LINKS to null.
const LINKS = {
  "node_modules/.bin/check": "../runner/run.sh",
  "node_modules/.bin/hello": "../hello/lib/cli.mjs",
  "node_modules/greeter": "hello",
};

test("answers a ping through its command", () => {
  assert.equal(execFileSync("node_modules/.bin/hello", ["--ping"], { encoding: "utf8" }), "pong\n");
});

test("finds the commands where npm put them", () => {
  for (const [path, text] of Object.entries(LINKS ?? {})) {
    assert.ok(lstatSync(path).isSymbolicLink(), path);
    assert.equal(readlinkSync(path), text);
  }
});
