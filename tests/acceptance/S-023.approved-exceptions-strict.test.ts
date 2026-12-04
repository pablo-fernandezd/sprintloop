// Stricter acceptance tests for S-023, written by the pull request's clean-context reviewer under
// ADR 0008. They assert only what AC1 to AC6 already require, for cases the locked tests leave
// open:
//   - AC1: an approved commit that deletes a listed file passes; the default branch's version of a
//     record is the one honoured when the branch rewrites it, approver included.
//   - AC1/AC4: the default branch is origin/HEAD's target before origin/main.
//   - AC3: an unapproved change to an approved file fails wherever it is: in an earlier commit,
//     in the index, or in the work tree.
//   - AC5: `spl move` that needs no exception runs as before and reads no record.
//   - AC6: every missing field, a target status that is not a state, an unknown field in `case`,
//     and a date that is not YYYY-MM-DD fail, naming the file and the field.
//
// Repositories are built as in the locked tests: offline, git config isolated, on the default
// branch `main` unless a case says otherwise, then the branch `s-081-work`.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const TIMEOUT = 60_000;

const ALPHA = "tests/acceptance/S-081.alpha.txt";
const BETA = "tests/acceptance/S-081.beta.txt";
const ONE = "tests/fixtures/locked/S-081/case/one.txt";
const GAMMA = "tests/acceptance/S-082.gamma.txt";
const STRICT_2 = "tests/acceptance/S-081.alpha-strict-2.test.ts";
const APPROVER = "Rowan Vale";
const APPROVER_2 = "Juniper Okafor";
const OUTSIDER = "Mallory Quist";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: GIT_ENV,
    timeout: TIMEOUT,
  });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}`, stdout: r.stdout };
}

function write(dir: string, files: Record<string, string | null>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) rmSync(full, { force: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}

function commit(dir: string, subject: string, files: Record<string, string | null>): string {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

const story = (id: string, status: string) =>
  [
    "---",
    `id: ${id}`,
    `title: "Fixture story ${id}"`,
    "epic: E1",
    `status: ${status}`,
    "risk: low",
    "sprint: 1",
    "depends_on: []",
    "scope:",
    "  include:",
    '    - "src/**"',
    "---",
    "",
    "## Story",
    "",
    "As a tester, I want a fixture, so that tests run.",
    "",
    "## Acceptance criteria",
    "",
    "- **AC1.** Given a fixture, When it is checked, Then the gate decides.",
    "",
  ].join("\n");

const WORKFLOW = [
  "version: 1",
  "states:",
  "  - id: specified",
  "  - id: in_progress",
  "  - id: verified",
  "  - id: in_review",
  "  - id: merged",
  "transitions:",
  "  - { from: specified, to: in_progress, gates: [] }",
  "  - { from: in_progress, to: verified, gates: [dod_local] }",
  "  - { from: verified, to: in_review, gates: [pr_opened] }",
  "  - { from: in_review, to: merged, gates: [human_approval] }",
  "gates:",
  "  dod_local:",
  "    description: Fixture gate.",
  "    commands:",
  '      - "node tools/exit.mjs 0"',
  "  pr_opened:",
  "    description: Fixture manual gate.",
  "  human_approval:",
  "    description: Fixture manual gate.",
  "oracle:",
  "  protected_paths:",
  '    - "tests/acceptance/**"',
  '    - "tests/fixtures/locked/**"',
  "",
].join("\n");

const BASE: Record<string, string> = {
  ".sprint/workflow.yaml": WORKFLOW,
  ".sprint/epics/E1.md": "---\nid: E1\ntitle: Fixture epic\nstories: [S-081, S-082, S-083]\n---\n",
  ".sprint/stories/S-081.md": story("S-081", "in_progress"),
  ".sprint/stories/S-082.md": story("S-082", "in_progress"),
  ".sprint/stories/S-083.md": story("S-083", "in_progress"),
  "tools/exit.mjs": "process.exit(Number(process.argv[2] ?? 0));\n",
  "src/app.txt": "app\n",
};

interface OracleCase {
  story?: string;
  commit: string;
  files: string[];
}
interface MoveCase {
  story?: string;
  from: string;
  to: string;
}

function record(id: string, c: OracleCase | MoveCase, approver = APPROVER): string {
  const lines = ["---", `id: ${id}`, `story: ${c.story ?? "S-081"}`];
  if ("commit" in c) {
    lines.push("rule: oracle_lock", "case:", `  commit: ${c.commit}`, "  files:");
    for (const f of c.files) lines.push(`    - ${f}`);
  } else {
    lines.push("rule: status_transition", "case:", `  from: ${c.from}`, `  to: ${c.to}`);
  }
  lines.push(
    `approved_by: ${approver}`,
    "approved_on: 2026-11-30",
    `approved_in: https://example.invalid/cards/${id}`,
    "---",
    "",
    "The rule does not fit this case; the other gates still hold.",
    "",
  );
  return lines.join("\n");
}

const recordPath = (id: string) => `.sprint/exceptions/${id}.md`;

interface Shas {
  c1: string;
  c2: string;
  early?: string;
}

interface RepoOptions {
  /** What C1 writes (null deletes). Default: ALPHA and ONE changed. */
  c1?: Record<string, string | null>;
  /** A commit between S-082's spec commit and C1, with this subject and these files. */
  early?: { subject: string; files: Record<string, string | null> };
  onMain?: (s: Shas) => Record<string, string>;
  branch?: string;
}

/** Builds the repository and leaves it on the branch s-081-work. */
function repo(options: RepoOptions = {}): { dir: string; shas: Shas } {
  const dir = mkdtempSync(join(tmpdir(), "spl-xs-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", options.branch ?? "main");
  commit(dir, "chore: base", BASE);
  commit(dir, "test(S-081): lock acceptance tests", {
    [ALPHA]: "alpha 1\n",
    [BETA]: "beta 1\n",
    [ONE]: "one 1\n",
  });
  commit(dir, "test(S-082): lock acceptance tests", { [GAMMA]: "gamma 1\n" });
  const early = options.early ? commit(dir, options.early.subject, options.early.files) : undefined;
  const c1 = commit(
    dir,
    "test(S-081): fix a locked helper",
    options.c1 ?? { [ALPHA]: "alpha 2\n", [ONE]: "one 2\n" },
  );
  const c2 = commit(
    dir,
    "test(S-081): strengthen the oracle with reviewer-written acceptance tests (round 2)",
    { [STRICT_2]: "strict 2\n" },
  );
  const shas: Shas = early === undefined ? { c1, c2 } : { c1, c2, early };
  if (options.onMain) commit(dir, "chore: record exceptions", options.onMain(shas));
  git(dir, "checkout", "-q", "-b", "s-081-work");
  return { dir, shas };
}

const approved = (s: Shas) => ({
  [recordPath("X-001")]: record("X-001", { commit: s.c1, files: [ALPHA, ONE] }),
  [recordPath("X-002")]: record("X-002", { commit: s.c2, files: [STRICT_2] }, APPROVER_2),
});

const short = (sha: string) => sha.slice(0, 7);

const statusOf = (dir: string, id: string) =>
  /^status: (\S+)$/m.exec(readFileSync(join(dir, ".sprint", "stories", `${id}.md`), "utf8"))?.[1];

describe("S-023 AC1 (strict): the approved case passes exactly as the default branch records it", () => {
  it(
    "passes an approved commit that deletes one listed file and changes the other",
    () => {
      const { dir, shas } = repo({ c1: { [ALPHA]: "alpha 2\n", [ONE]: null }, onMain: approved });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).toBe(0);
      for (const word of ["X-001", APPROVER, short(shas.c1), ALPHA, ONE]) {
        expect(r.out).toContain(word);
      }
      expect(r.out).not.toContain(BETA);
    },
    TIMEOUT,
  );

  it(
    "honours the default branch's version of a record that the branch rewrites, approver included",
    () => {
      const { dir, shas } = repo({ onMain: approved });
      commit(dir, "chore: rewrite X-001", {
        [recordPath("X-001")]: record("X-001", { commit: shas.c1, files: [ALPHA, ONE] }, OUTSIDER),
      });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).toBe(0);
      for (const word of ["X-001", "X-002", APPROVER, APPROVER_2, short(shas.c1), ALPHA, ONE]) {
        expect(r.out).toContain(word);
      }
      expect(r.out).not.toContain(OUTSIDER);
    },
    TIMEOUT,
  );
});

describe("S-023 AC1/AC4 (strict): the default branch is origin/HEAD's target, else origin/main", () => {
  /** A bare remote with `main` and `trunk`; `records` go on one of them; origin/HEAD -> trunk. */
  function withRemote(recordsOn: "main" | "trunk") {
    const { dir, shas } = repo();
    const remote = mkdtempSync(join(tmpdir(), "spl-xs-remote-"));
    dirs.push(remote);
    git(remote, "init", "-q", "--bare");
    git(dir, "remote", "add", "origin", remote);
    git(dir, "checkout", "-q", "-b", "trunk", "main");
    if (recordsOn === "trunk") commit(dir, "chore: record exceptions", approved(shas));
    git(dir, "checkout", "-q", "main");
    if (recordsOn === "main") commit(dir, "chore: record exceptions", approved(shas));
    git(dir, "push", "-q", "origin", "main", "trunk");
    git(dir, "fetch", "-q", "origin");
    git(dir, "remote", "set-head", "origin", "trunk");
    git(dir, "checkout", "-q", "s-081-work");
    git(dir, "merge", "-q", "--ff-only", recordsOn);
    return dir;
  }

  it(
    "honours records on origin/HEAD's target when origin/main lacks them",
    () => {
      const r = spl(withRemote("trunk"), "check", "dod", "S-081");
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("X-001");
      expect(r.out).toContain("X-002");
    },
    TIMEOUT,
  );

  it(
    "ignores records on origin/main when origin/HEAD's target lacks them",
    () => {
      const r = spl(withRemote("main"), "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(recordPath("X-001"));
      for (const path of [ALPHA, ONE, STRICT_2]) expect(r.out).toContain(path);
    },
    TIMEOUT,
  );
});

describe("S-023 AC3 (strict): a change to an approved file that no record covers fails", () => {
  it(
    "fails on an unapproved commit that changed an approved file before the approved commit",
    () => {
      const { dir, shas } = repo({
        early: { subject: "test(S-081): an unapproved edit", files: { [ONE]: "one 1b\n" } },
        onMain: approved,
      });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(ONE);
      expect(r.out).toContain(short(shas.early as string));
      expect(r.out).not.toContain(ALPHA);
      expect(r.out).not.toContain(STRICT_2);
    },
    TIMEOUT,
  );

  it(
    "fails on an approved file changed in the work tree or in the index after the approved commit",
    () => {
      const { dir } = repo({ onMain: approved });
      write(dir, { [ALPHA]: "alpha in the work tree\n" });
      const tree = spl(dir, "check", "dod", "S-081");
      expect(tree.status, tree.out).not.toBe(0);
      expect(tree.out).toContain(ALPHA);
      expect(tree.out).not.toContain(ONE);
      expect(tree.out).not.toContain(STRICT_2);

      git(dir, "checkout", "--", ALPHA);
      write(dir, { [ONE]: "one in the index\n" });
      git(dir, "add", ONE);
      const index = spl(dir, "check", "dod", "S-081");
      expect(index.status, index.out).not.toBe(0);
      expect(index.out).toContain(ONE);
      expect(index.out).not.toContain(ALPHA);
      expect(index.out).not.toContain(STRICT_2);
    },
    TIMEOUT,
  );
});

describe("S-023 AC4 (strict): the note on an ignored record says why", () => {
  it(
    "says, on the line that names the ignored record, that only records on the default branch count",
    () => {
      const { dir, shas } = repo();
      commit(dir, "chore: approve my own exception", approved(shas));
      write(dir, { [recordPath("X-003")]: record("X-003", { from: "in_progress", to: "merged" }) });
      const check = spl(dir, "check", "dod", "S-081");
      const move = spl(dir, "move", "S-081", "merged");
      for (const [r, id] of [
        [check, "X-001"],
        [check, "X-002"],
        [move, "X-003"],
      ] as const) {
        expect(r.status, r.out).not.toBe(0);
        const line = r.out.split("\n").find((l) => l.includes(recordPath(id)));
        expect(line, r.out).toBeDefined();
        expect(line).toContain("default branch");
      }
      expect(statusOf(dir, "S-081")).toBe("in_progress");
    },
    TIMEOUT,
  );
});

describe("S-023 AC5 (strict): a record file on the default branch that is not a valid record fails", () => {
  it(
    "fails and names a record whose id is not its file name",
    () => {
      const { dir } = repo({
        onMain: (s) => ({
          ...approved(s),
          [recordPath("X-003")]: record("X-003", { from: "in_progress", to: "merged" }),
          [recordPath("X-006")]: record("X-007", { from: "in_progress", to: "verified" }),
        }),
      });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain("X-006.md");
      // The work tree holds the same broken file, so `spl move` refuses either way; the check above
      // is the one that reads the default branch.
    },
    TIMEOUT,
  );

  it(
    "fails and names a record that is a symbolic link on the default branch",
    () => {
      const { dir } = repo({ onMain: approved });
      git(dir, "checkout", "-q", "main");
      const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: dir,
        encoding: "utf8",
        env: GIT_ENV,
        input: "X-001.md",
      }).stdout.trim();
      git(dir, "update-index", "--add", "--cacheinfo", `120000,${blob},${recordPath("X-006")}`);
      git(dir, "commit", "-q", "-m", "chore: link a record");
      git(dir, "checkout", "-q", "-f", "s-081-work");
      git(dir, "merge", "-q", "--ff-only", "main");
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain("X-006.md");
    },
    TIMEOUT,
  );
});

describe("S-023 AC5 (strict): spl move that needs no exception reads no record", () => {
  const moves = (dir: string, word: string) => {
    write(dir, { ".sprint/stories/S-083.md": story("S-083", "specified") });
    const plain = spl(dir, "move", "S-083", "in_progress");
    expect(plain.status, plain.out).toBe(0);
    expect(statusOf(dir, "S-083")).toBe("in_progress");
    const gated = spl(dir, "move", "S-082", "verified");
    expect(gated.status, gated.out).toBe(0);
    expect(statusOf(dir, "S-082")).toBe("verified");
    for (const r of [plain, gated]) {
      expect(r.out).not.toContain(word);
      expect(r.out).not.toContain("X-00");
      expect(r.out).not.toContain(".sprint/exceptions");
    }
  };

  it(
    "moves as before when there is no default branch",
    () => {
      const { dir } = repo({ branch: "trunk", onMain: approved });
      moves(dir, "default branch");
    },
    TIMEOUT,
  );

  it(
    "moves as before when HEAD has no merge base with the default branch",
    () => {
      const { dir } = repo({ branch: "trunk", onMain: approved });
      git(dir, "checkout", "-q", "--orphan", "main");
      git(dir, "rm", "-q", "-r", "-f", ".");
      commit(dir, "chore: unrelated", { "other.txt": "x\n" });
      git(dir, "checkout", "-q", "s-081-work");
      moves(dir, "merge base");
    },
    TIMEOUT,
  );
});

// --- AC6 works on plain folders, without git. ---

function project(files: Record<string, string | null> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-xs-"));
  dirs.push(dir);
  write(dir, { ...BASE, ...files });
  return dir;
}

const SHA = "0123456789abcdef0123456789abcdef01234567";
const oracleRecord = record("X-001", { commit: SHA, files: [ALPHA, ONE] });
const moveRecord = record("X-003", { from: "in_progress", to: "merged" });
const VALID = { [recordPath("X-001")]: oracleRecord, [recordPath("X-003")]: moveRecord };

describe("S-023 AC6 (strict): spl validate names the file and the field of every schema problem", () => {
  const drop = (text: string, line: RegExp) => text.replace(line, "");
  const cases: [string, string, string, RegExp][] = [
    ["a missing id", "X-001", drop(oracleRecord, /^id: .*\n/m), /\bid\b/],
    ["a missing story", "X-001", drop(oracleRecord, /^story: .*\n/m), /\bstory\b/],
    ["a missing rule", "X-001", drop(oracleRecord, /^rule: .*\n/m), /\brule\b/],
    ["a missing case", "X-001", oracleRecord.replace(/^case:\n( {2}.*\n)+/m, ""), /\bcase\b/],
    ["a missing date", "X-003", drop(moveRecord, /^approved_on: .*\n/m), /\bapproved_on\b/],
    ["a missing link", "X-003", drop(moveRecord, /^approved_in: .*\n/m), /\bapproved_in\b/],
    ["a missing commit", "X-001", drop(oracleRecord, /^ {2}commit: .*\n/m), /\bcommit\b/],
    [
      "a missing file list",
      "X-001",
      oracleRecord.replace(/^ {2}files:\n( {4}- .*\n)+/m, ""),
      /\bfiles\b/,
    ],
    ["a missing source status", "X-003", drop(moveRecord, /^ {2}from: .*\n/m), /\bfrom\b/],
    ["a missing target status", "X-003", drop(moveRecord, /^ {2}to: .*\n/m), /\bcase\.to\b/],
    [
      "a target status that is not a state",
      "X-003",
      moveRecord.replace("to: merged", "to: limbo"),
      /\bcase\.to\b/,
    ],
    [
      "an unknown field in the case",
      "X-001",
      oracleRecord.replace("  files:", "  remark: hi\n  files:"),
      /\bremark\b/,
    ],
    // A 7-digit SHA like the locked test's `0123456` is read by YAML as a number, so it fails for
    // its type alone; these two stay strings and must fail for their length.
    [
      "an abbreviated commit that YAML reads as a string",
      "X-001",
      oracleRecord.replace(SHA, "abcdef0"),
      /\bcommit\b/,
    ],
    [
      "a commit one character short of a full SHA",
      "X-001",
      oracleRecord.replace(SHA, SHA.slice(0, 39)),
      /\bcommit\b/,
    ],
    [
      "a date without its day",
      "X-003",
      moveRecord.replace("2026-11-30", "2026-11"),
      /\bapproved_on\b/,
    ],
  ];
  for (const [what, id, text, field] of cases) {
    it(
      `fails on ${what}, naming the file and the field`,
      () => {
        expect(text).not.toBe(VALID[recordPath(id)]);
        const r = spl(project({ ...VALID, [recordPath(id)]: text }), "validate");
        expect(r.status, r.out).not.toBe(0);
        const lines = r.out.split("\n").filter((l) => l.includes(`${id}.md`));
        expect(
          lines.some((l) => field.test(l)),
          r.out,
        ).toBe(true);
        const sibling = id === "X-001" ? "X-003" : "X-001";
        expect(r.out).not.toContain(`${sibling}.md`);
      },
      TIMEOUT,
    );
  }
});
