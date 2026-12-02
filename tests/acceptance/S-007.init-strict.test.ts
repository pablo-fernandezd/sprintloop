// Stricter acceptance tests for S-007, written by the clean-context reviewer. Locked oracle: do
// not edit while S-007 is in progress. S-007.init.test.ts checks the end state; these check that
// AC2 and AC3 write nothing at all, not even a file that is removed again before exit: the target,
// the current directory and the temp directory (TMPDIR, TMP, TEMP) keep every entry, byte and
// timestamp. Fixtures are the locked ones of S-007.init.test.ts.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const FIXTURES = "tests/fixtures/locked/S-007";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir, empty or holding a copy of a fixture. */
function project(fixture?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s007-"));
  dirs.push(dir);
  if (fixture) cpSync(join(FIXTURES, fixture), dir, { recursive: true });
  return dir;
}

/** Every entry under `root`, root included: kind, mtime and ctime in ns, and file bytes. */
function snapshot(root: string, rel = "."): Record<string, string> {
  const path = join(root, rel);
  const stat = lstatSync(path, { bigint: true });
  const times = `${stat.mtimeNs}/${stat.ctimeNs}`;
  if (!stat.isDirectory()) {
    return { [rel]: `${times} ${stat.isFile() ? readFileSync(path, "latin1") : "<other>"}` };
  }
  const entries: Record<string, string> = { [rel]: `<dir> ${times}` };
  for (const name of readdirSync(path).sort()) {
    Object.assign(entries, snapshot(root, rel === "." ? name : `${rel}/${name}`));
  }
  return entries;
}

/** Runs `spl <args>` from `cwd` with an empty temp dir, and checks that nothing was written. */
function runWritingNothing(target: string, cwd: string, args: string[]) {
  const temp = project();
  const watched = [target, cwd, temp];
  const before = watched.map((dir) => snapshot(dir));
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp },
  });
  expect(watched.map((dir) => snapshot(dir))).toEqual(before);
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("S-007 AC2, strict: init with an existing .sprint/ writes nothing", () => {
  const cases: [string, () => string][] = [
    ["a hand-written workflow only", () => project("partial")],
    ["epics, stories and sprints", () => project("populated")],
    [
      "an empty .sprint/ folder",
      () => {
        const dir = project();
        mkdirSync(join(dir, ".sprint"));
        return dir;
      },
    ],
    [
      "a .sprint file instead of a folder",
      () => {
        const dir = project();
        writeFileSync(join(dir, ".sprint"), "not a folder\n");
        return dir;
      },
    ],
  ];

  for (const [name, make] of cases) {
    for (const args of [["init"], ["init", "--dry-run"]]) {
      it(`${name}: \`${args.join(" ")}\` exits 1 and writes nothing, even briefly`, () => {
        const dir = make();
        expect(runWritingNothing(dir, project(), [...args, "--dir", dir]).code).toBe(1);
        expect(runWritingNothing(dir, dir, args).code).toBe(1);
      });
    }
  }
});

describe("S-007 AC3, strict: init --dry-run writes nothing", () => {
  it("leaves the target, the current directory and the temp directory as they were", () => {
    const empty = project();
    const r = runWritingNothing(empty, project(), ["init", "--dry-run", "--dir", empty]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(".sprint/workflow.yaml");

    const existing = project("partial");
    rmSync(join(existing, ".sprint"), { recursive: true });
    const here = runWritingNothing(existing, existing, ["init", "--dry-run"]);
    expect(here.code).toBe(0);
    expect(here.out).toContain(".sprint/workflow.yaml");
  });
});
