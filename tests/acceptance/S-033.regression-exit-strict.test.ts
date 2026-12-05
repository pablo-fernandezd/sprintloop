// Strict test for S-033 (ADR 0008), from the security review of PR #144.
// AC2: the command exits 0 only if the regression command exits 0 at boundary 0 and at every
// reference boundary, and it runs every layer twice: a regression command that exits non-zero in
// either of its two runs fails the check.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect, it } from "vitest";
import { parse, parseDocument } from "yaml";

const FIX = resolve("tests/fixtures/locked/S-033");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s033-strict-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it("fails when the regression command exits non-zero in the second of its two runs", () => {
  cpSync(FIX, join(scratch, "copy"), { recursive: true });
  const bench = join(scratch, "copy", "sprint");
  const file = join(bench, "benchmark.yaml");
  const b = parse(readFileSync(file, "utf8"));
  // Its tests pass every time; the command exits 1 on its second call only.
  const count = join(scratch, "count");
  b.regression_command = `${b.regression_command}; s=$?; n=$(cat '${count}' 2>/dev/null || echo 0); echo $((n + 1)) > '${count}'; [ $s = 0 ] && [ $n != 1 ]`;
  writeFileSync(file, parseDocument(JSON.stringify(b)).toString());
  const before = readFileSync(file);
  const tmp = mkdtempSync(join(scratch, "tmp-"));
  const r = spawnSync(
    process.execPath,
    [CLI, "bench", "check-reference", bench, "--write-expected"],
    { encoding: "utf8", env: { ...process.env, ...GIT_ENV, TMPDIR: tmp }, timeout: 55_000 },
  );
  const out = `${r.stdout}${r.stderr}`;
  expect(Number(readFileSync(count, "utf8")), out).toBeGreaterThanOrEqual(2);
  expect(r.status, out).toBe(1);
  expect(r.stderr, out).toMatch(/^✗ boundary 0: .*exit/m);
  expect(readFileSync(file).equals(before)).toBe(true);
});
