// Stricter acceptance tests for S-033, round 2, written by the pull request's clean-context
// reviewer (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC2
// already requires, for two mutants that the locked and strict tests let through: the regression
// command's exit code checked in the second of its two runs only, and a Definition of Done wall
// time that leaves out its first command. Every test works on a copy of the locked fixture.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse, parseDocument } from "yaml";

const FIX = resolve("tests/fixtures/locked/S-033");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s033-strict-2-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let count = 0;
const fresh = (name: string) => {
  const dir = join(scratch, `${name}-${count++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** A copy of the fixture; returns the benchmark folder. */
function copy(): string {
  const root = fresh("copy");
  cpSync(FIX, root, { recursive: true });
  return join(root, "sprint");
}

type Result = { code: number | null; stdout: string; stderr: string };

/** Runs `spl bench check-reference` with its own TMPDIR. */
function check(bench: string, ...args: string[]): Result {
  const r = spawnSync(process.execPath, [CLI, "bench", "check-reference", bench, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, TMPDIR: fresh("tmp") },
    timeout: 55_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("AC2: the regression command exits 0 at boundary 0, and every layer runs twice", () => {
  it("fails when the regression command exits non-zero in the first of its two runs only", () => {
    const bench = copy();
    const file = join(bench, "benchmark.yaml");
    const b = parse(readFileSync(file, "utf8"));
    // Its tests pass every time; the command exits 1 on its first call only.
    const calls = join(fresh("count"), "count");
    b.regression_command = `${b.regression_command}; s=$?; n=$(cat '${calls}' 2>/dev/null || echo 0); echo $((n + 1)) > '${calls}'; [ $s = 0 ] && [ $n != 0 ]`;
    writeFileSync(file, parseDocument(JSON.stringify(b)).toString());
    const before = readFileSync(file);
    const r = check(bench, "--write-expected");
    const out = `${r.stdout}${r.stderr}`;
    expect(Number(readFileSync(calls, "utf8")), out).toBeGreaterThanOrEqual(2);
    expect(r.code, out).toBe(1);
    expect(r.stdout).not.toMatch(/✓/);
    expect(r.stderr, out).toMatch(/^✗ boundary 0: .*exit/m);
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});

describe("AC2: the Definition of Done's wall time is printed", () => {
  it("counts every command of the Definition of Done, the first included", () => {
    // S-401's visible tests, which the first command runs, take at least 1.5 s.
    const bench = copy();
    appendFileSync(
      join(bench, "given/S-401/mul.test.js"),
      'test("multiplies slowly", async () => {\n  await new Promise((r) => setTimeout(r, 1500));\n  assert.equal(mul(2, 2), 4);\n});\n',
    );
    const r = check(bench);
    const out = `${r.stdout}${r.stderr}`;
    expect(r.code, out).toBe(0);
    const took = /^S-401: the Definition of Done took (\d+) ms/m.exec(r.stdout)?.[1];
    expect(Number(took), out).toBeGreaterThanOrEqual(1500);
  });
});
