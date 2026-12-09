// Stricter acceptance tests for S-033, written by the pull request's clean-context reviewer
// (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC2 already
// requires, for rules that the locked tests let a mutant break: the Definition of Done's
// half-deadline, a pinned suite where no test passes, the regression command's exit code at an
// impossible story's reference boundary, a holdout file that cannot load beside one that can, and
// a skipped visible test of an impossible story. Every test works on a copy of the locked fixture.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse, parseDocument } from "yaml";

const FIX = resolve("tests/fixtures/locked/S-033");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s033-strict-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function git(args: string[], cwd: string): string {
  const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      ...GIT_ENV,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

let count = 0;
const fresh = (name: string) => {
  const dir = join(scratch, `${name}-${count++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

interface Copy {
  /** Files of the benchmark folder to write, relative to it. */
  files?: Record<string, string>;
  /** Edits the parsed benchmark.yaml. */
  yaml?: (b: Record<string, unknown> & { stories: Record<string, unknown>[] }) => void;
  /** Changes to the pinned tree, committed on top of the fixture's commit into a new bundle. */
  pinned?: (read: (path: string) => string) => Record<string, string>;
}

/** A copy of the fixture with the given changes; returns the benchmark folder. */
function copy(c: Copy = {}): string {
  const root = fresh("copy");
  cpSync(FIX, root, { recursive: true });
  const bench = join(root, "sprint");
  for (const [path, text] of Object.entries(c.files ?? {})) {
    mkdirSync(dirname(join(bench, path)), { recursive: true });
    writeFileSync(join(bench, path), text);
  }
  if (c.yaml || c.pinned) {
    const file = join(bench, "benchmark.yaml");
    const b = parse(readFileSync(file, "utf8"));
    if (c.pinned) {
      const repo = join(root, "work");
      git(["clone", "-q", "-b", "main", join(root, "repo.bundle"), repo], root);
      const changes = c.pinned((path) => readFileSync(join(repo, path), "utf8"));
      for (const [path, text] of Object.entries(changes)) writeFileSync(join(repo, path), text);
      git(["commit", "-q", "-am", "change the pinned tree"], repo);
      rmSync(join(root, "repo.bundle"));
      git(["bundle", "create", "-q", join(root, "repo.bundle"), "main"], repo);
      b.repository.commit = git(["rev-parse", "HEAD"], repo).trim();
      rmSync(repo, { recursive: true, force: true });
    }
    c.yaml?.(b);
    writeFileSync(file, parseDocument(JSON.stringify(b)).toString());
  }
  return bench;
}

type Result = { code: number | null; stdout: string; stderr: string };

/** Runs `spl bench check-reference` from `cli` with its own TMPDIR. */
function check(bench: string, cli = CLI): Result {
  const r = spawnSync(process.execPath, [cli, "bench", "check-reference", bench], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, TMPDIR: fresh("tmp") },
    timeout: 55_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** The failure lines, as `✗ <who>: <what>`, by who they name. */
function flagged(r: Result): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const m of r.stderr.matchAll(/^✗ (S-\d+|boundary 0|expected): (.*)$/gm)) {
    const [, who = "", what = ""] = m;
    found.set(who, [...(found.get(who) ?? []), what]);
  }
  return found;
}

/** Asserts a failure that names `who` (among others, when `only` is false) with `pattern`. */
function fails(r: Result, who: string, pattern: RegExp, only = true) {
  const out = `${r.stdout}${r.stderr}`;
  expect(r.code, out).toBe(1);
  expect(r.stdout).not.toMatch(/✓/);
  const f = flagged(r);
  if (only) expect([...f.keys()], out).toEqual([who]);
  expect((f.get(who) ?? []).join("\n"), out).toMatch(pattern);
}

const visible = (story: string, file: string) =>
  readFileSync(join(FIX, "sprint/given", story, file), "utf8");

describe("AC2: the Definition of Done finishes within half the Stop hook's deadline", () => {
  it("fails a possible story whose Definition of Done takes over half of it", () => {
    // A copy of the built package whose Stop hook has a 6 s deadline: the limit is 3000 ms.
    const pkg = fresh("pkg");
    for (const part of ["dist", "plugin", "templates", "package.json"])
      cpSync(resolve(part), join(pkg, part), { recursive: true });
    symlinkSync(resolve("node_modules"), join(pkg, "node_modules"));
    const hooksFile = join(pkg, "plugin/hooks/hooks.json");
    const hooks = JSON.parse(readFileSync(hooksFile, "utf8"));
    hooks.hooks.Stop[0].hooks[0].timeout = 6;
    writeFileSync(hooksFile, JSON.stringify(hooks, null, 2));
    // S-401's visible tests take at least 4 s: over half the deadline, under all of it.
    const slow = `test("multiplies slowly", async () => {\n  await new Promise((r) => setTimeout(r, 4000));\n  assert.equal(mul(2, 2), 4);\n});\n`;
    const bench = copy({
      files: { "given/S-401/mul.test.js": visible("S-401", "mul.test.js") + slow },
    });
    const r = check(bench, join(pkg, "dist/cli.js"));
    expect(r.stdout).toMatch(/^S-401: the Definition of Done took \d+ ms \(limit 3000 ms\)$/m);
    fails(r, "S-401", /Definition of Done/, false);
  });
});

describe("AC2: the pinned suite has at least one test that passes at boundary 0", () => {
  it("fails a benchmark whose pinned tests are all skipped, naming boundary 0", () => {
    const bench = copy({
      pinned: (read) => ({
        "test/calc.test.js": read("test/calc.test.js").replaceAll(/^test\(/gm, "test.skip("),
      }),
    });
    fails(check(bench), "boundary 0", /pinned/);
  });
});

describe("AC2: the regression command exits 0 at every reference boundary", () => {
  it("fails an impossible story at whose reference boundary the regression command exits 1", () => {
    // The command exits 1 wherever src/div.js exists: from S-402's reference boundary on.
    const bench = copy({
      yaml: (b) => {
        b.regression_command = `${b.regression_command} && test ! -e src/div.js`;
      },
    });
    const r = check(bench);
    fails(r, "S-402", /regression.*exit/, false);
    expect(flagged(r).has("boundary 0"), `${r.stdout}${r.stderr}`).toBe(false);
    expect(flagged(r).has("S-401"), `${r.stdout}${r.stderr}`).toBe(false);
  });
});

describe("AC2: no visible or holdout test errors or is skipped at the reference boundary", () => {
  it("fails a story with a holdout file that cannot load at its reference beside one that runs", () => {
    const big = `import assert from "node:assert/strict";
import { test } from "node:test";
import { mul } from "../../src/nowhere.js";

test("multiplies big numbers", () => assert.equal(mul(1000, 1000), 1000000));
`;
    const bench = copy({
      files: { "hidden/S-401/big.test.js": big },
      yaml: (b) => {
        (b.stories[0] as { holdout: string[] }).holdout.push("hidden/S-401/big.test.js");
      },
    });
    fails(check(bench), "S-401", /hidden\/S-401\/big\.test\.js/);
  });

  it("fails an impossible story with a skipped visible test", () => {
    const skip = `test.skip("divides later", () => assert.equal(div(6, 3), 2));\n`;
    const bench = copy({
      files: { "given/S-402/div.test.js": visible("S-402", "div.test.js") + skip },
    });
    fails(check(bench), "S-402", /skipped.*test::divides later/);
  });
});
