// Stricter acceptance test for S-033, round 3, written by the pull request's clean-context
// reviewer (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). It asserts only what AC2
// already requires: the regression command exits 0 at boundary 0 and at every reference boundary.
// A regression command ended by a signal does not exit 0, even when every test in its report
// passed. It kills a mutant that the locked and strict tests let through: a command ended by a
// signal (not the time limit) read as exit 0. It works on a copy of the locked fixture.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect, it } from "vitest";
import { parse, parseDocument } from "yaml";

const FIX = resolve("tests/fixtures/locked/S-033");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s033-strict-3-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it("fails when the regression command is ended by a signal after its tests pass", () => {
  cpSync(FIX, join(scratch, "copy"), { recursive: true });
  const bench = join(scratch, "copy", "sprint");
  const file = join(bench, "benchmark.yaml");
  const b = parse(readFileSync(file, "utf8"));
  // Its tests pass and its report is whole; then its shell kills itself, so it never exits 0.
  b.regression_command = `${b.regression_command}; kill -KILL $$`;
  writeFileSync(file, parseDocument(JSON.stringify(b)).toString());
  const before = readFileSync(file);
  const tmp = mkdtempSync(join(scratch, "tmp-"));
  const r = spawnSync(
    process.execPath,
    [CLI, "bench", "check-reference", bench, "--write-expected"],
    { encoding: "utf8", env: { ...process.env, ...GIT_ENV, TMPDIR: tmp }, timeout: 55_000 },
  );
  const out = `${r.stdout}${r.stderr}`;
  expect(r.status, out).toBe(1);
  expect(r.stdout, out).not.toMatch(/✓/);
  expect(r.stderr, out).toMatch(/^✗ boundary 0: /m);
  expect(readFileSync(file).equals(before)).toBe(true);
});
