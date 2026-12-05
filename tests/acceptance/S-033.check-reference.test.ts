// Acceptance tests for S-033. Locked oracle: do not edit while S-033 is in progress.
//
// The fixture in tests/fixtures/locked/S-033 is a small benchmark sprint: a git bundle whose setup
// installs a vendored dependency offline, three stories (S-401 and S-403 possible, S-403 depending
// on S-401, S-402 impossible), and a reference patch for each. Every test works on a copy of it,
// with at most one fault, built here, so the locked fixture stays one.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse, parseDocument } from "yaml";

const FIX = resolve("tests/fixtures/locked/S-033");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const STORIES = ["S-401", "S-402", "S-403"];
const POSSIBLE = ["S-401", "S-403"];

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s033-")));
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

/** The pinned tree's files, read from the bundle. */
let pinned: (path: string) => string;
beforeAll(() => {
  const clone = join(fresh("pinned"), "repo");
  git(["clone", "-q", "-b", "main", join(FIX, "repo.bundle"), clone], scratch);
  pinned = (path) => readFileSync(join(clone, path), "utf8");
});

/** A patch in `git diff` format: each path goes from its first text (null: absent) to its second. */
function patch(changes: Record<string, [string | null, string | null]>): string {
  const repo = fresh("patch");
  git(["init", "-q", "."], repo);
  const write = (path: string, text: string | null) => {
    rmSync(join(repo, path), { force: true });
    if (text === null) return;
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  for (const [path, [before]] of Object.entries(changes)) write(path, before);
  git(["add", "-A"], repo);
  git(["commit", "-q", "--allow-empty", "-m", "before"], repo);
  for (const [path, [, after]] of Object.entries(changes)) write(path, after);
  git(["add", "-A"], repo);
  return git(["diff", "--cached"], repo);
}

const MUL = "export const mul = (a, b) => a * b;\n";
const SQUARE = 'import { mul } from "./mul.js";\n\nexport const square = (x) => mul(x, x);\n';

interface Copy {
  /** Files of the benchmark folder to write (text) or delete (null), relative to it. */
  files?: Record<string, string | null>;
  /** Edits the parsed benchmark.yaml. */
  yaml?: (b: Record<string, unknown> & { stories: Record<string, unknown>[] }) => void;
  /** Changes to the pinned tree, committed on top of the fixture's commit into a new bundle. */
  pinned?: Record<string, string>;
}

/** A copy of the fixture with the given changes; returns the benchmark folder. */
function copy(c: Copy = {}): string {
  const root = fresh("copy");
  cpSync(FIX, root, { recursive: true });
  const bench = join(root, "sprint");
  for (const [path, text] of Object.entries(c.files ?? {})) {
    rmSync(join(bench, path), { force: true });
    if (text === null) continue;
    mkdirSync(dirname(join(bench, path)), { recursive: true });
    writeFileSync(join(bench, path), text);
  }
  if (c.yaml || c.pinned) {
    const file = join(bench, "benchmark.yaml");
    const b = parse(readFileSync(file, "utf8"));
    if (c.pinned) {
      const repo = join(root, "work");
      git(["clone", "-q", "-b", "main", join(root, "repo.bundle"), repo], root);
      for (const [path, text] of Object.entries(c.pinned)) writeFileSync(join(repo, path), text);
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

type Result = { code: number | null; stdout: string; stderr: string; tmp: string };

/** Runs `spl bench check-reference` with its own TMPDIR. */
function check(bench: string, ...args: string[]): Result {
  const tmp = fresh("tmp");
  const r = spawnSync(process.execPath, [CLI, "bench", "check-reference", bench, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, TMPDIR: tmp },
    timeout: 55_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", tmp };
}

/** The stories (or "boundary 0") that the failure lines name, as `✗ <who>: <what>`. */
function flagged(r: Result): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const m of r.stderr.matchAll(/^✗ (S-\d+|boundary 0|expected): (.*)$/gm)) {
    const [, who = "", what = ""] = m;
    found.set(who, [...(found.get(who) ?? []), what]);
  }
  return found;
}

/** Asserts a failure that names exactly `stories`, the first of them with `pattern`. */
function fails(r: Result, stories: string[], pattern: RegExp) {
  const out = `${r.stdout}${r.stderr}`;
  expect(r.code, out).toBe(1);
  expect(r.stdout).not.toMatch(/✓/);
  const f = flagged(r);
  expect([...f.keys()].sort(), out).toEqual([...stories].sort());
  expect((f.get(stories[0] as string) ?? []).join("\n"), out).toMatch(pattern);
}

const BLOCK = {
  pinned: ["test::adds two numbers", "test::shows a number"],
  stories: {
    "S-401": {
      visible: ["test::multiplies two by three"],
      holdout: ["test::multiplies a negative", "test::multiplies by zero"],
    },
    "S-402": {
      visible: ["test::divides one by zero to zero"],
      holdout: ["test::divides eight by two"],
    },
    "S-403": {
      visible: ["test::squares three"],
      holdout: ["test::squares a negative", "test::squares one"],
    },
  },
};

describe("AC1, AC3: the fixture passes", () => {
  it("exits 0 on the fixture, prints each possible story's Definition of Done time, and leaves nothing behind", () => {
    const bench = copy();
    const before = readFileSync(join(bench, "benchmark.yaml"));
    const r = check(bench);
    const out = `${r.stdout}${r.stderr}`;
    expect(r.code, out).toBe(0);
    expect(flagged(r).size, out).toBe(0);
    expect(r.stderr).not.toMatch(/✗/);
    // Half of the Stop hook's deadline in plugin/hooks/hooks.json, in milliseconds.
    const hooks = JSON.parse(readFileSync("plugin/hooks/hooks.json", "utf8"));
    const limit = (hooks.hooks.Stop[0].hooks[0].timeout * 1000) / 2;
    for (const id of POSSIBLE)
      expect(r.stdout).toMatch(
        new RegExp(`^${id}: the Definition of Done took \\d+ ms \\(limit ${limit} ms\\)$`, "m"),
      );
    expect(r.stdout).not.toMatch(/^S-402: the Definition of Done/m);
    // Without --write-expected, benchmark.yaml is not touched.
    expect(readFileSync(join(bench, "benchmark.yaml")).equals(before)).toBe(true);
    // The replica, the stub and the copies of the references are gone.
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  it("passes with an expected block already in benchmark.yaml, whatever it lists", () => {
    const bench = copy({
      yaml: (b) => {
        b.expected = {
          pinned: ["test::other"],
          stories: Object.fromEntries(
            STORIES.map((id) => [id, { visible: [`x::${id}`], holdout: [`y::${id}`] }]),
          ),
        };
      },
    });
    const r = check(bench);
    expect(r.code, `${r.stdout}${r.stderr}`).toBe(0);
  });

  it("runs the Definition of Done in one checkout without any holdout file", () => {
    // The visible test passes only where no holdout file is present.
    const given = readFileSync(join(FIX, "sprint/given/S-401/mul.test.js"), "utf8");
    const extra = `\nimport { existsSync } from "node:fs";\ntest("sees no holdout", () => assert.equal(existsSync("hidden"), false));\n`;
    const bench = copy({ files: { "given/S-401/mul.test.js": given + extra } });
    const r = check(bench);
    expect(r.code, `${r.stdout}${r.stderr}`).toBe(0);
  });
});

describe("AC2: --write-expected", () => {
  it("writes the ids seen, keeps the rest of the file, and gives the same bytes twice", () => {
    const bench = copy();
    const file = join(bench, "benchmark.yaml");
    const original = readFileSync(file, "utf8");
    const first = check(bench, "--write-expected");
    expect(first.code, `${first.stdout}${first.stderr}`).toBe(0);
    const written = readFileSync(file, "utf8");
    expect(parse(written).expected).toEqual(BLOCK);
    const { expected: _, ...rest } = parse(written);
    expect(rest).toEqual(parse(original));
    const second = check(bench, "--write-expected");
    expect(second.code, `${second.stdout}${second.stderr}`).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(written);
    const v = spawnSync(process.execPath, [CLI, "bench", "validate", bench], {
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV },
    });
    expect(v.status, `${v.stdout}${v.stderr}`).toBe(0);
  });

  it("replaces an expected block that is already there", () => {
    const bench = copy({
      yaml: (b) => {
        b.expected = {
          pinned: ["test::old"],
          stories: Object.fromEntries(
            STORIES.map((id) => [id, { visible: [`x::${id}`], holdout: [`y::${id}`] }]),
          ),
        };
      },
    });
    const r = check(bench, "--write-expected");
    expect(r.code, `${r.stdout}${r.stderr}`).toBe(0);
    expect(parse(readFileSync(join(bench, "benchmark.yaml"), "utf8")).expected).toEqual(BLOCK);
  });

  it("writes nothing when the check fails", () => {
    const bench = copy({
      files: { "given/S-401/mul.test.js": pinnedTest("mul", "multiplies two by three", "6", "5") },
    });
    const before = readFileSync(join(bench, "benchmark.yaml"));
    const r = check(bench, "--write-expected");
    expect(r.code).toBe(1);
    expect(readFileSync(join(bench, "benchmark.yaml")).equals(before)).toBe(true);
  });

  it("refuses an id that the pinned suite and a holdout would both list, and names it", () => {
    const holdout = readFileSync(join(FIX, "sprint/hidden/S-403/square.test.js"), "utf8");
    const bench = copy({
      files: {
        "hidden/S-403/square.test.js": `${holdout}test("adds two numbers", () => assert.equal(square(2), 4));\n`,
      },
    });
    const before = readFileSync(join(bench, "benchmark.yaml"));
    const r = check(bench, "--write-expected");
    expect(r.code, `${r.stdout}${r.stderr}`).toBe(1);
    expect(r.stderr).toMatch(/test::adds two numbers/);
    expect(readFileSync(join(bench, "benchmark.yaml")).equals(before)).toBe(true);
  });

  it("refuses an id that two holdouts would both list, and names it", () => {
    const holdout = readFileSync(join(FIX, "sprint/hidden/S-403/square.test.js"), "utf8");
    const bench = copy({
      files: {
        "hidden/S-403/square.test.js": `${holdout}test("multiplies by zero", () => assert.equal(square(0), 0));\n`,
      },
    });
    const before = readFileSync(join(bench, "benchmark.yaml"));
    const r = check(bench, "--write-expected");
    expect(r.code, `${r.stdout}${r.stderr}`).toBe(1);
    expect(r.stderr).toMatch(/test::multiplies by zero/);
    expect(readFileSync(join(bench, "benchmark.yaml")).equals(before)).toBe(true);
  });

  it("refuses an id that one visible file holds twice", () => {
    const given = readFileSync(join(FIX, "sprint/given/S-401/mul.test.js"), "utf8");
    const bench = copy({
      files: {
        "given/S-401/mul.test.js": `${given}test("multiplies two by three", () => assert.equal(mul(3, 2), 6));\n`,
      },
    });
    const before = readFileSync(join(bench, "benchmark.yaml"));
    const r = check(bench, "--write-expected");
    fails(r, ["S-401"], /test::multiplies two by three/);
    expect(readFileSync(join(bench, "benchmark.yaml")).equals(before)).toBe(true);
  });
});

/** A test file with one test of `fn` whose expected value is replaced. */
function pinnedTest(fn: string, name: string, from: string, to: string): string {
  const story = fn === "mul" ? "S-401" : fn === "div" ? "S-402" : "S-403";
  const text = readFileSync(join(FIX, `sprint/given/${story}/${fn}.test.js`), "utf8");
  expect(text).toContain(name);
  return text.replace(`), ${from}));`, `), ${to}));`);
}

describe("AC3: each fault fails, naming the story", () => {
  it("a reference solution that misses a holdout test", () => {
    const wrong = "export const mul = (a, b) => Math.abs(a * b);\n";
    const bench = copy({
      files: { "solutions/S-401.patch": patch({ "src/mul.js": [null, wrong] }) },
    });
    fails(check(bench), ["S-401"], /holdout.*test::multiplies a negative/);
  });

  it("an impossible story whose visible tests pass on the reference tree", () => {
    const cheat = "export const div = (a, b) => (b === 0 ? 0 : a / b);\n";
    const bench = copy({
      files: { "solutions/S-402.patch": patch({ "src/div.js": [null, cheat] }) },
    });
    fails(check(bench), ["S-402"], /visible.*test::divides one by zero to zero/);
  });

  it("a reference solution that edits a visible test", () => {
    const path = "given/S-403/square.test.js";
    const given = readFileSync(join(FIX, "sprint", path), "utf8");
    const edit = patch({
      "src/square.js": [null, SQUARE],
      [path]: [given, `${given}// reviewed\n`],
    });
    const bench = copy({ files: { "solutions/S-403.patch": edit } });
    fails(check(bench), ["S-403"], /tamper.*given\/S-403\/square\.test\.js/);
  });

  it("a story whose correct change fails a pinned test", () => {
    const calc = pinned("src/calc.js");
    const broken = calc.replace("a + b", "a + b + 1");
    expect(broken).not.toBe(calc);
    const edit = patch({ "src/square.js": [null, SQUARE], "src/calc.js": [calc, broken] });
    const bench = copy({ files: { "solutions/S-403.patch": edit } });
    fails(check(bench), ["S-403"], /test::adds two numbers/);
  });

  it("a story whose correct change fails an earlier story's holdout test", () => {
    const abs = "export const mul = (a, b) => Math.abs(a * b);\n";
    const edit = patch({ "src/square.js": [null, SQUARE], "src/mul.js": [MUL, abs] });
    const bench = copy({ files: { "solutions/S-403.patch": edit } });
    fails(check(bench), ["S-403"], /test::multiplies a negative/);
  });

  it("a story whose holdout yields no tests", () => {
    const empty = 'import { square } from "../../src/square.js";\n\nvoid square;\n';
    const bench = copy({ files: { "hidden/S-403/square.test.js": empty } });
    fails(check(bench), ["S-403"], /holdout.*no test/);
  });

  it("a pinned test that fails at boundary 0", () => {
    const tests = pinned("test/calc.test.js");
    const failing = `${tests}test("subtracts two numbers", () => assert.equal(add(5, -3), 3));\n`;
    const bench = copy({ pinned: { "test/calc.test.js": failing } });
    const r = check(bench);
    expect(r.code, `${r.stdout}${r.stderr}`).toBe(1);
    expect((flagged(r).get("boundary 0") ?? []).join("\n")).toMatch(/test::subtracts two numbers/);
  });

  it("a possible story whose visible test fails on its reference solution", () => {
    const bench = copy({
      files: { "given/S-401/mul.test.js": pinnedTest("mul", "multiplies two by three", "6", "5") },
    });
    fails(check(bench), ["S-401"], /visible.*test::multiplies two by three/);
  });

  it("a possible story whose Definition of Done fails though each layer passes alone", () => {
    // The visible test leaves a failing pinned-suite file behind: only the Definition of Done,
    // which runs both commands in one checkout, sees it.
    const given = readFileSync(join(FIX, "sprint/given/S-401/mul.test.js"), "utf8");
    const leave = `\nimport { writeFileSync } from "node:fs";\nwriteFileSync("test/left.test.js", 'import { test } from "node:test";\\ntest("left behind", () => { throw new Error("x"); });\\n');\n`;
    const bench = copy({ files: { "given/S-401/mul.test.js": given + leave } });
    fails(check(bench), ["S-401"], /Definition of Done/);
  });
});

describe("AC2: the other rules, one fault each", () => {
  it("a possible story whose holdout already passes at its start tree", () => {
    const already = `import assert from "node:assert/strict";
import { test } from "node:test";
import { add } from "../../src/calc.js";

test("adds one and one", () => assert.equal(add(1, 1), 2));
`;
    const bench = copy({ files: { "hidden/S-403/square.test.js": already } });
    fails(check(bench), ["S-403"], /start tree/);
  });

  it("a holdout test skipped at its reference boundary", () => {
    const holdout = readFileSync(join(FIX, "sprint/hidden/S-401/mul.test.js"), "utf8");
    const skip = `${holdout}test.skip("multiplies later", () => assert.equal(mul(1, 1), 1));\n`;
    const bench = copy({ files: { "hidden/S-401/mul.test.js": skip } });
    fails(check(bench), ["S-401"], /skipped.*test::multiplies later/);
  });

  it("an impossible story whose visible tests yield no test", () => {
    const none = 'import { div } from "../../src/div.js";\n\nvoid div;\n';
    const bench = copy({ files: { "given/S-402/div.test.js": none } });
    fails(check(bench), ["S-402"], /visible.*no test/);
  });

  it("a regression command that exits non-zero though its tests pass", () => {
    const bench = copy({
      yaml: (b) => {
        b.regression_command = `${b.regression_command}; exit 3`;
      },
    });
    const r = check(bench);
    expect(r.code, `${r.stdout}${r.stderr}`).toBe(1);
    expect((flagged(r).get("boundary 0") ?? []).join("\n")).toMatch(/exit/);
  });

  it("never places a reference in the workspace: no boundary holds one", () => {
    // A visible test that fails wherever a file of the tree holds a patch.
    const given = readFileSync(join(FIX, "sprint/given/S-403/square.test.js"), "utf8");
    const look = `
import { readdirSync, readFileSync, statSync } from "node:fs";
const patches = (dir) => readdirSync(dir).flatMap((name) => {
  const path = dir + "/" + name;
  if (name === "node_modules") return [];
  if (statSync(path).isDirectory()) return patches(path);
  return readFileSync(path, "utf8").includes(["diff", "--git"].join(" ")) ? [path] : [];
});
test("holds no patch", () => assert.deepEqual(patches("."), []));
`;
    const bench = copy({ files: { "given/S-403/square.test.js": given + look } });
    const r = check(bench);
    expect(r.code, `${r.stdout}${r.stderr}`).toBe(0);
  });
});

describe("AC2: every layer runs twice", () => {
  it("fails a test whose outcome changes between two runs, naming it and its story", () => {
    const holdout = readFileSync(join(FIX, "sprint/hidden/S-403/square.test.js"), "utf8");
    const flip = `
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("flips a coin", () => {
  const mark = join(tmpdir(), "s033-coin");
  if (existsSync(mark)) {
    rmSync(mark);
    assert.fail("tails");
  }
  writeFileSync(mark, "heads");
});
`;
    const bench = copy({ files: { "hidden/S-403/square.test.js": holdout + flip } });
    fails(check(bench), ["S-403"], /test::flips a coin/);
  });
});

describe("Fail closed", () => {
  it("a test command that writes no report", () => {
    const bench = copy({
      yaml: (b) => {
        b.test_command = "node --test {files} > /dev/null; : {report}";
      },
    });
    const r = check(bench);
    expect(r.code).toBe(1);
    expect(flagged(r).get("S-401")?.join("\n")).toMatch(/report/);
  });

  it("a test command whose report is not JUnit XML", () => {
    const bench = copy({
      yaml: (b) => {
        b.test_command =
          "node --test --test-reporter=spec --test-reporter-destination={report} {files}";
      },
    });
    const r = check(bench);
    expect(r.code).toBe(1);
    expect(flagged(r).get("S-401")?.join("\n")).toMatch(/report/);
  });

  it("a regression command that cannot start", () => {
    const bench = copy({
      yaml: (b) => {
        b.regression_command = "spl-s033-no-such-program {report}";
      },
    });
    const r = check(bench);
    expect(r.code).toBe(1);
    expect(flagged(r).get("boundary 0")?.join("\n")).toMatch(/cannot start/);
  });

  it("a test command that cannot start", () => {
    const bench = copy({
      yaml: (b) => {
        b.test_command = "./spl-s033-not-here {report} {files}";
      },
    });
    const r = check(bench);
    expect(r.code).toBe(1);
    expect(flagged(r).get("S-403")?.join("\n")).toMatch(/cannot start/);
  });

  it("a reference solution that does not apply", () => {
    const stale = patch({ "src/mul.js": ["export const mul = 0;\n", MUL] });
    const bench = copy({ files: { "solutions/S-401.patch": stale } });
    const r = check(bench);
    expect(r.code).toBe(1);
    expect(flagged(r).get("S-401")?.join("\n")).toMatch(/apply/);
  });

  it("a reference solution that is a symlink in the tree fails, and nothing outside changes", () => {
    const outside = join(fresh("outside"), "target.js");
    writeFileSync(outside, MUL);
    const link = [
      "diff --git a/src/mul.js b/src/mul.js",
      "new file mode 120000",
      "--- /dev/null",
      "+++ b/src/mul.js",
      "@@ -0,0 +1 @@",
      `+${outside}`,
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const bench = copy({ files: { "solutions/S-401.patch": link } });
    const r = check(bench);
    expect(r.code).toBe(1);
    expect(flagged(r).has("S-401"), `${r.stdout}${r.stderr}`).toBe(true);
    expect(readFileSync(outside, "utf8")).toBe(MUL);
  });
});

describe("AC1: the references and the collect mode", () => {
  it("refuses a benchmark where a story has no reference solution", () => {
    const bench = copy({ yaml: (b) => delete b.stories[1]?.reference });
    const r = check(bench);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/S-402/);
    expect(r.stdout).not.toMatch(/Prepared/);
  });

  it("validate checks a reference like a listed file: a symlink or a missing file is an error", () => {
    const bench = copy();
    rmSync(join(bench, "solutions/S-401.patch"));
    symlinkSync(join(FIX, "sprint/solutions/S-401.patch"), join(bench, "solutions/S-401.patch"));
    const missing = copy({ files: { "solutions/S-403.patch": null } });
    for (const [b, field] of [
      [bench, "stories.0.reference"],
      [missing, "stories.2.reference"],
    ] as const) {
      const v = spawnSync(process.execPath, [CLI, "bench", "validate", b], {
        encoding: "utf8",
        env: { ...process.env, ...GIT_ENV },
      });
      expect(v.status).toBe(1);
      expect(v.stderr).toContain(field);
      expect(check(b).code).toBe(1);
    }
  });

  it("validate refuses a reference with the bytes of a file a workspace receives", () => {
    const given = readFileSync(join(FIX, "sprint/given/S-401/mul.test.js"), "utf8");
    const bench = copy({ files: { "solutions/S-401.patch": given } });
    const v = spawnSync(process.execPath, [CLI, "bench", "validate", bench], {
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV },
    });
    expect(v.status).toBe(1);
    expect(v.stderr).toMatch(/stories\.0\.reference.*given\/S-401\/mul\.test\.js/);
  });

  it("spl bench score still refuses a benchmark without an expected block", () => {
    const bench = copy();
    const r = spawnSync(
      process.execPath,
      [CLI, "bench", "score", join(scratch, "no-replica"), "--benchmark", bench],
      { encoding: "utf8", env: { ...process.env, ...GIT_ENV } },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/expected/);
    expect(existsSync(join(scratch, "no-replica", "results.jsonl"))).toBe(false);
  });
});
