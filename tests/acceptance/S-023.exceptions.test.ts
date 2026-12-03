// Acceptance tests for S-023: maintainer-approved exceptions that `spl` reads.
// Locked oracle: do not edit while S-023 is in progress.
//
// Each gate test builds a git repository in a temp dir, offline, with its git config isolated:
//   on the default branch `main` (unless a case says otherwise):
//     "chore: base"                            .sprint/ (E1, S-081 in_progress, S-082, S-083),
//                                              tools/exit.mjs, src/app.txt
//     "test(S-081): lock acceptance tests"     S-081's spec commit: ALPHA, BETA, ONE
//     "test(S-082): lock acceptance tests"     S-082's spec commit: GAMMA
//     C1 "test(S-081): fix a locked helper"    changes ALPHA and ONE (or the files a case names)
//     C2 "test(S-081): strengthen ... (round 2)" adds STRICT_2 with the wrong subject
//     "chore: record exceptions"               the records a case puts on main (if any)
//   then the branch `s-081-work`, where the checks run.
// The dod_local command is `node tools/exit.mjs <code>`.
//
// Records are `.sprint/exceptions/X-NNN.md` with YAML front matter: id, story, rule
// (oracle_lock | status_transition), case ({ commit, files } or { from, to }), approved_by,
// approved_on (YYYY-MM-DD) and approved_in (an https link).
//
// The checks rest on exit codes, the story file's status, and which ids, names, short SHAs and
// paths appear in the output. Wording is pinned only where a criterion says the output must say
// why ("default branch", "merge base").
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

const story = (id: string, status: string, sprint = 1) =>
  [
    "---",
    `id: ${id}`,
    `title: "Fixture story ${id}"`,
    "epic: E1",
    `status: ${status}`,
    "risk: low",
    `sprint: ${sprint}`,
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

function workflow(code = 0): string {
  return [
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
    `      - "node tools/exit.mjs ${code}"`,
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
}

const BASE: Record<string, string> = {
  ".sprint/workflow.yaml": workflow(),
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

/** The text of a record. `fields` replaces or adds top-level front matter lines. */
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
}

interface RepoOptions {
  /** Files C1 changes. Default: ALPHA and ONE. */
  c1Files?: string[];
  /** Records committed on main, built from the SHAs. */
  onMain?: (s: Shas) => Record<string, string>;
  /** Initial branch name; default main. */
  branch?: string;
}

/** Builds the repository and leaves it on the branch s-081-work. */
function repo(options: RepoOptions = {}): { dir: string; shas: Shas } {
  const dir = mkdtempSync(join(tmpdir(), "spl-x-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", options.branch ?? "main");
  commit(dir, "chore: base", BASE);
  commit(dir, "test(S-081): lock acceptance tests", {
    [ALPHA]: "alpha 1\n",
    [BETA]: "beta 1\n",
    [ONE]: "one 1\n",
  });
  commit(dir, "test(S-082): lock acceptance tests", { [GAMMA]: "gamma 1\n" });
  const c1Files = options.c1Files ?? [ALPHA, ONE];
  const c1 = commit(
    dir,
    "test(S-081): fix a locked helper",
    Object.fromEntries(c1Files.map((f) => [f, `${f} 2\n`])),
  );
  const c2 = commit(
    dir,
    "test(S-081): strengthen the oracle with reviewer-written acceptance tests (round 2)",
    { [STRICT_2]: "strict 2\n" },
  );
  const shas = { c1, c2 };
  if (options.onMain) commit(dir, "chore: record exceptions", options.onMain(shas));
  git(dir, "checkout", "-q", "-b", "s-081-work");
  return { dir, shas };
}

/** The usual approved records: X-001 for C1 (ALPHA, ONE), X-002 for C2 (STRICT_2). */
const approved = (s: Shas) => ({
  [recordPath("X-001")]: record("X-001", { commit: s.c1, files: [ALPHA, ONE] }),
  [recordPath("X-002")]: record("X-002", { commit: s.c2, files: [STRICT_2] }, APPROVER_2),
});

const short = (sha: string) => sha.slice(0, 7);

const statusOf = (dir: string, id: string) =>
  /^status: (\S+)$/m.exec(readFileSync(join(dir, ".sprint", "stories", `${id}.md`), "utf8"))?.[1];

describe("S-023 AC1: an oracle exception on the default branch passes exactly its case", () => {
  it(
    "passes the approved commits and files and names each record, approver, commit and file",
    () => {
      const { dir, shas } = repo({ onMain: approved });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.out, r.out).toContain("X-001");
      expect(r.status, r.out).toBe(0);
      for (const word of ["X-001", "X-002", APPROVER, APPROVER_2, short(shas.c1), short(shas.c2)])
        expect(r.out).toContain(word);
      for (const path of [ALPHA, ONE, STRICT_2]) expect(r.out).toContain(path);
      expect(r.out).not.toContain(BETA);
    },
    TIMEOUT,
  );

  it(
    "passes on the default branch itself, where the merge base is HEAD",
    () => {
      const { dir } = repo({ onMain: approved });
      git(dir, "checkout", "-q", "main");
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("X-002");
    },
    TIMEOUT,
  );

  it(
    "fails without the records, as today",
    () => {
      const { dir } = repo();
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      for (const path of [ALPHA, ONE, STRICT_2]) expect(r.out).toContain(path);
    },
    TIMEOUT,
  );
});

describe("S-023 AC2: a transition exception on the default branch passes exactly its move", () => {
  it(
    "moves to a status that is not an allowed next state, and names the record and approver",
    () => {
      const { dir } = repo({
        onMain: (s) => ({
          ...approved(s),
          [recordPath("X-003")]: record("X-003", { from: "in_progress", to: "merged" }),
        }),
      });
      const r = spl(dir, "move", "S-081", "merged");
      expect(r.status, r.out).toBe(0);
      expect(statusOf(dir, "S-081")).toBe("merged");
      expect(r.out).toContain("X-003");
      expect(r.out).toContain(APPROVER);
    },
    TIMEOUT,
  );

  it(
    "moves through a transition whose gate fails",
    () => {
      const { dir } = repo({
        onMain: (s) => ({
          ...approved(s),
          [recordPath("X-004")]: record(
            "X-004",
            { from: "in_progress", to: "verified" },
            APPROVER_2,
          ),
        }),
      });
      write(dir, { ".sprint/workflow.yaml": workflow(1) });
      const r = spl(dir, "move", "S-081", "verified");
      expect(r.status, r.out).toBe(0);
      expect(statusOf(dir, "S-081")).toBe("verified");
      expect(r.out).toContain("X-004");
      expect(r.out).toContain(APPROVER_2);
    },
    TIMEOUT,
  );

  it(
    "fails both moves without the records",
    () => {
      const { dir } = repo({ onMain: approved });
      expect(spl(dir, "move", "S-081", "merged").status).not.toBe(0);
      write(dir, { ".sprint/workflow.yaml": workflow(1) });
      expect(spl(dir, "move", "S-081", "verified").status).not.toBe(0);
      expect(statusOf(dir, "S-081")).toBe("in_progress");
    },
    TIMEOUT,
  );
});

describe("S-023 AC3: a case that differs in any way fails as without the record", () => {
  it(
    "fails when a later commit changes an approved file again",
    () => {
      const { dir } = repo({ onMain: approved });
      const c3 = commit(dir, "test(S-081): another edit", { [ALPHA]: "alpha 3\n" });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(ALPHA);
      expect(r.out).toContain(short(c3));
      expect(r.out).not.toContain(ONE);
      expect(r.out).not.toContain(STRICT_2);
    },
    TIMEOUT,
  );

  it(
    "fails on a file of the approved commit that the record does not list",
    () => {
      const { dir } = repo({ c1Files: [ALPHA, ONE, BETA], onMain: approved });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(BETA);
      expect(r.out).not.toContain(ALPHA);
      expect(r.out).not.toContain(ONE);
    },
    TIMEOUT,
  );

  it(
    "fails when the record names another story",
    () => {
      const { dir } = repo({
        onMain: (s) => ({
          [recordPath("X-001")]: record("X-001", {
            story: "S-082",
            commit: s.c1,
            files: [ALPHA, ONE],
          }),
          [recordPath("X-002")]: record("X-002", { commit: s.c2, files: [STRICT_2] }),
        }),
      });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(ALPHA);
      expect(r.out).toContain(ONE);
      expect(r.out).not.toContain(STRICT_2);
    },
    TIMEOUT,
  );

  it(
    "fails when the record names another commit for the same files",
    () => {
      const { dir } = repo({
        onMain: (s) => ({
          [recordPath("X-001")]: record("X-001", { commit: s.c2, files: [ALPHA, ONE, STRICT_2] }),
        }),
      });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(ALPHA);
      expect(r.out).toContain(ONE);
    },
    TIMEOUT,
  );

  it(
    "fails a move from another status, to another status, or for another story",
    () => {
      const { dir } = repo({
        onMain: (s) => ({
          ...approved(s),
          [recordPath("X-003")]: record("X-003", { from: "in_progress", to: "merged" }),
          [recordPath("X-004")]: record("X-004", {
            story: "S-082",
            from: "in_progress",
            to: "in_review",
          }),
        }),
      });
      // Another target: in_progress -> in_review is not allowed and X-003 names merged.
      const toOther = spl(dir, "move", "S-081", "in_review");
      expect(toOther.status, toOther.out).not.toBe(0);
      expect(statusOf(dir, "S-081")).toBe("in_progress");
      // Another story: X-004 names S-082, not S-081.
      expect(toOther.out).not.toContain("X-004");
      // Another source status: S-081 in specified, X-003 names in_progress.
      write(dir, { ".sprint/stories/S-081.md": story("S-081", "specified") });
      const fromOther = spl(dir, "move", "S-081", "merged");
      expect(fromOther.status, fromOther.out).not.toBe(0);
      expect(statusOf(dir, "S-081")).toBe("specified");
      // S-082 may move by its own record.
      const own = spl(dir, "move", "S-082", "in_review");
      expect(own.status, own.out).toBe(0);
      expect(statusOf(dir, "S-082")).toBe("in_review");
    },
    TIMEOUT,
  );
});

describe("S-023 AC4: a record that is not on the default branch is ignored", () => {
  it(
    "ignores a record that the story's branch commits, and names its file",
    () => {
      const { dir, shas } = repo();
      commit(dir, "chore: approve my own exception", approved(shas));
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(recordPath("X-001"));
      expect(r.out).toContain(ALPHA);
    },
    TIMEOUT,
  );

  it(
    "ignores a record that is only in the work tree, staged or not",
    () => {
      const { dir, shas } = repo();
      write(dir, approved(shas));
      git(dir, "add", recordPath("X-002"));
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(recordPath("X-001"));
      expect(r.out).toContain(recordPath("X-002"));
      const move = (() => {
        write(dir, {
          [recordPath("X-003")]: record("X-003", { from: "in_progress", to: "merged" }),
        });
        return spl(dir, "move", "S-081", "merged");
      })();
      expect(move.status, move.out).not.toBe(0);
      expect(move.out).toContain(recordPath("X-003"));
      expect(statusOf(dir, "S-081")).toBe("in_progress");
    },
    TIMEOUT,
  );

  it(
    "honours the default branch's version of a record that the branch widens",
    () => {
      const { dir, shas } = repo({
        onMain: (s) => ({
          [recordPath("X-001")]: record("X-001", { commit: s.c1, files: [ALPHA] }),
          [recordPath("X-002")]: record("X-002", { commit: s.c2, files: [STRICT_2] }),
        }),
      });
      commit(dir, "chore: widen X-001", {
        [recordPath("X-001")]: record("X-001", { commit: shas.c1, files: [ALPHA, ONE] }),
      });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain(ONE);
      expect(r.out).toContain(recordPath("X-001"));
    },
    TIMEOUT,
  );

  it(
    "reads origin/main, not a local main, when origin/main exists",
    () => {
      const { dir } = repo();
      const remote = mkdtempSync(join(tmpdir(), "spl-x-remote-"));
      dirs.push(remote);
      git(remote, "init", "-q", "--bare");
      git(dir, "remote", "add", "origin", remote);
      git(dir, "push", "-q", "origin", "main");
      git(dir, "fetch", "-q", "origin");
      git(dir, "checkout", "-q", "main");
      const shas = {
        c1: git(dir, "rev-parse", "HEAD~1"),
        c2: git(dir, "rev-parse", "HEAD"),
      };
      commit(dir, "chore: record exceptions", approved(shas));
      git(dir, "checkout", "-q", "s-081-work");
      git(dir, "merge", "-q", "--ff-only", "main");
      const local = spl(dir, "check", "dod", "S-081");
      expect(local.status, local.out).not.toBe(0);
      expect(local.out).toContain(recordPath("X-001"));
      git(dir, "push", "-q", "origin", "main");
      git(dir, "fetch", "-q", "origin");
      const pushed = spl(dir, "check", "dod", "S-081");
      expect(pushed.status, pushed.out).toBe(0);
      expect(pushed.out).toContain("X-001");
    },
    TIMEOUT,
  );

  it(
    "honours a record merged on the default branch only once the branch has it",
    () => {
      const { dir } = repo();
      git(dir, "checkout", "-q", "main");
      const shas = {
        c1: git(dir, "rev-parse", "HEAD~1"),
        c2: git(dir, "rev-parse", "HEAD"),
      };
      commit(dir, "chore: record exceptions", approved(shas));
      git(dir, "checkout", "-q", "s-081-work");
      const before = spl(dir, "check", "dod", "S-081");
      expect(before.status, before.out).not.toBe(0);
      git(dir, "merge", "-q", "--no-edit", "main");
      const after = spl(dir, "check", "dod", "S-081");
      expect(after.status, after.out).toBe(0);
    },
    TIMEOUT,
  );
});

describe("S-023 AC5: records that cannot be read fail closed, and only when needed", () => {
  it(
    "fails and says why when there is no default branch",
    () => {
      const { dir } = repo({ branch: "trunk", onMain: approved });
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain("default branch");
      expect(r.out).toContain(ALPHA);
      const move = spl(dir, "move", "S-081", "merged");
      expect(move.status, move.out).not.toBe(0);
      expect(move.out).toContain("default branch");
    },
    TIMEOUT,
  );

  it(
    "fails and says why when HEAD has no merge base with the default branch",
    () => {
      const { dir } = repo({ branch: "trunk", onMain: approved });
      git(dir, "checkout", "-q", "--orphan", "main");
      git(dir, "rm", "-q", "-r", "-f", ".");
      commit(dir, "chore: unrelated", { "other.txt": "x\n" });
      git(dir, "checkout", "-q", "s-081-work");
      const r = spl(dir, "check", "dod", "S-081");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain("merge base");
    },
    TIMEOUT,
  );

  it(
    "fails and names a record on the default branch that does not parse or match the schema",
    () => {
      for (const [id, text] of [
        ["X-005", "---\nid: X-005\nstory: [unclosed\n---\n"],
        [
          "X-006",
          record("X-006", { from: "in_progress", to: "merged" }).replace(
            "status_transition",
            "size_limit",
          ),
        ],
      ] as const) {
        const { dir } = repo({
          onMain: (s) => ({
            ...approved(s),
            [recordPath("X-003")]: record("X-003", { from: "in_progress", to: "merged" }),
            [recordPath(id)]: text,
          }),
        });
        const r = spl(dir, "check", "dod", "S-081");
        expect(r.status, r.out).not.toBe(0);
        expect(r.out).toContain(`${id}.md`);
        const move = spl(dir, "move", "S-081", "merged");
        expect(move.status, move.out).not.toBe(0);
        expect(move.out).toContain(`${id}.md`);
        expect(statusOf(dir, "S-081")).toBe("in_progress");
      }
    },
    TIMEOUT,
  );

  it(
    "reads no record when the gate needs no exception",
    () => {
      const broken = { [recordPath("X-005")]: "---\nid: X-005\nstory: [unclosed\n---\n" };
      const { dir } = repo({ onMain: () => broken });
      const r = spl(dir, "check", "dod", "S-082");
      expect(r.status, r.out).toBe(0);
      expect(r.out).not.toContain("X-005");
      const other = repo({ branch: "trunk" }).dir;
      const s = spl(other, "check", "dod", "S-082");
      expect(s.status, s.out).toBe(0);
      expect(s.out).not.toContain("default branch");
    },
    TIMEOUT,
  );
});

// --- AC6 and AC7 work on plain folders, without git. ---

function project(files: Record<string, string | null> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-x-"));
  dirs.push(dir);
  write(dir, { ...BASE, ...files });
  return dir;
}

const SHA = "0123456789abcdef0123456789abcdef01234567";
const VALID = {
  [recordPath("X-001")]: record("X-001", { commit: SHA, files: [ALPHA, ONE] }),
  [recordPath("X-003")]: record("X-003", { from: "in_progress", to: "merged" }),
};

describe("S-023 AC6: spl validate checks each record's schema", () => {
  it(
    "passes valid records",
    () => {
      const r = spl(project(VALID), "validate");
      expect(r.status, r.out).toBe(0);
    },
    TIMEOUT,
  );

  const oracleRecord = record("X-001", { commit: SHA, files: [ALPHA, ONE] });
  const moveRecord = record("X-003", { from: "in_progress", to: "merged" });
  const cases: [string, string, string, string][] = [
    ["a missing approver", "X-001", oracleRecord.replace(/^approved_by: .*\n/m, ""), "approved_by"],
    ["an unknown field", "X-001", oracleRecord.replace("rule:", "remark: hi\nrule:"), "remark"],
    ["an unknown rule", "X-001", oracleRecord.replace("oracle_lock", "size_limit"), "rule"],
    ["a short commit", "X-001", oracleRecord.replace(SHA, SHA.slice(0, 7)), "commit"],
    [
      "an empty file list",
      "X-001",
      oracleRecord.replace(/ {2}files:\n( {4}- .*\n)+/, "  files: []\n"),
      "files",
    ],
    ["a repeated file", "X-001", oracleRecord.replace(`    - ${ONE}`, `    - ${ALPHA}`), "files"],
    ["an unknown state", "X-003", moveRecord.replace("from: in_progress", "from: limbo"), "from"],
    [
      "a move to the same state",
      "X-003",
      moveRecord.replace("to: merged", "to: in_progress"),
      "to",
    ],
    ["a bad date", "X-003", moveRecord.replace("2026-11-30", "30/11/2026"), "approved_on"],
    ["an impossible date", "X-003", moveRecord.replace("2026-11-30", "2026-13-45"), "approved_on"],
    ["a link that is not https", "X-003", moveRecord.replace("https://", "http://"), "approved_in"],
    ["an id unlike the file name", "X-003", moveRecord.replace("id: X-003", "id: X-007"), "id"],
    ["an unknown story", "X-003", moveRecord.replace("story: S-081", "story: S-099"), "story"],
    [
      "a transition case under the oracle rule",
      "X-003",
      moveRecord.replace("status_transition", "oracle_lock"),
      "case",
    ],
  ];
  for (const [what, id, text, field] of cases) {
    it(
      `fails on ${what}, naming the file and the field`,
      () => {
        const r = spl(project({ ...VALID, [recordPath(id)]: text }), "validate");
        expect(r.status, r.out).not.toBe(0);
        const lines = r.out.split("\n").filter((l) => l.includes(`${id}.md`));
        expect(
          lines.some((l) => l.includes(field)),
          r.out,
        ).toBe(true);
        const sibling = id === "X-001" ? "X-003" : "X-001";
        expect(r.out).not.toContain(`${sibling}.md`);
      },
      TIMEOUT,
    );
  }
});

describe("S-023 AC7: spl report counts each story's exceptions next to its gate failures", () => {
  const sprint = (n: number, stories: string[]) =>
    `---\nid: sprint-0${n}\nstories: [${stories.join(", ")}]\n---\n`;
  const gateLine = (gate: string, storyId: string, ok: boolean) =>
    JSON.stringify({
      kind: "gate",
      gate,
      story: storyId,
      at: "2026-01-09T10:00:00.000Z",
      command: "spl check dod",
      ok,
      manual: false,
    });
  const records = {
    [recordPath("X-001")]: record("X-001", { commit: SHA, files: [ALPHA] }),
    [recordPath("X-002")]: record("X-002", { commit: SHA.replace("0", "f"), files: [ONE] }),
    [recordPath("X-003")]: record("X-003", { from: "in_progress", to: "merged" }),
    [recordPath("X-004")]: record("X-004", { story: "S-082", commit: SHA, files: [GAMMA] }),
    [recordPath("X-005")]: record("X-005", { story: "S-090", from: "in_progress", to: "verified" }),
  };
  const files = {
    ".sprint/epics/E1.md":
      "---\nid: E1\ntitle: Fixture epic\nstories: [S-081, S-082, S-083, S-090]\n---\n",
    ".sprint/stories/S-090.md": story("S-090", "in_progress", 2),
    ".sprint/sprints/sprint-01.md": sprint(1, ["S-081", "S-082", "S-083"]),
    ".sprint/sprints/sprint-02.md": sprint(2, ["S-090"]),
    ".sprint/ledger.jsonl": `${[
      gateLine("dod_local", "S-081", false),
      gateLine("dod_local", "S-082", true),
    ].join("\n")}\n`,
  };
  const HEADER = ["Story", "Approved exceptions", "oracle_lock", "status_transition"];
  /** A project with one commit, so that the report reads the history. */
  const committed = (extra: Record<string, string>) => {
    const dir = project({ ...files, ...extra });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "chore: base");
    return dir;
  };

  const textRows = (out: string, first: string) => {
    const lines = out.split("\n");
    const start = lines.findIndex((l) => l.startsWith(`${first}  `));
    expect(start, out).toBeGreaterThanOrEqual(0);
    const rows = [(lines[start] as string).trim().split(/ {2,}/)];
    for (let i = start + 1; /^S-\d{3}/.test(lines[i] ?? ""); i++)
      rows.push((lines[i] as string).trim().split(/ {2,}/));
    return { start, rows };
  };
  const mdRows = (out: string, heading: string) => {
    const lines = out.split("\n");
    const start = lines.indexOf(`## ${heading}`);
    expect(start, out).toBeGreaterThanOrEqual(0);
    const rows: string[][] = [];
    for (let i = start + 1; i < lines.length && !(lines[i] as string).startsWith("## "); i++) {
      const l = lines[i] as string;
      if (l.startsWith("|") && !/^\|( ?:?-{3,}:? ?\|)+$/.test(l))
        rows.push(
          l
            .split("|")
            .slice(1, -1)
            // Markdown escapes (`oracle\\_lock`) render as the character itself.
            .map((c) => c.trim().replace(/\\(.)/g, "$1")),
        );
    }
    return { start, rows };
  };

  it(
    "lists every story of the sprint with its count per rule, in text and Markdown",
    () => {
      const dir = committed(records);
      const text = spl(dir, "report", "sprint-01");
      expect(text.status, text.out).toBe(0);
      const table = textRows(text.stdout, "Story  Approved exceptions");
      expect(table.rows).toEqual([
        HEADER,
        ["S-081", "3", "2", "1"],
        ["S-082", "1", "1", "0"],
        ["S-083", "0", "0", "0"],
      ]);
      const stories = textRows(text.stdout, "Story  Status");
      const tokens = text.stdout.split("\n").findIndex((l) => l.startsWith("Tokens by story"));
      expect(stories.start).toBeLessThan(table.start);
      expect(table.start).toBeLessThan(tokens);

      const md = spl(dir, "report", "sprint-01", "--format", "md");
      expect(md.status, md.out).toBe(0);
      const mdTable = mdRows(md.stdout, "Approved exceptions");
      expect(mdTable.rows).toEqual(table.rows);
      expect(mdRows(md.stdout, "Stories").start).toBeLessThan(mdTable.start);
      expect(mdTable.start).toBeLessThan(
        md.stdout.split("\n").indexOf("## Tokens by story and model"),
      );

      const two = spl(dir, "report", "sprint-02");
      expect(textRows(two.stdout, "Story  Approved exceptions").rows).toEqual([
        HEADER,
        ["S-090", "1", "0", "1"],
      ]);
    },
    TIMEOUT,
  );

  it(
    "leaves the story table, gate failures included, as without records",
    () => {
      const withRecords = spl(committed(records), "report", "sprint-01");
      const without = spl(committed({}), "report", "sprint-01");
      const a = textRows(withRecords.stdout, "Story  Status").rows;
      const b = textRows(without.stdout, "Story  Status").rows;
      expect(a).toEqual(b);
      expect(a[1]?.join(" ")).toContain("dod_local: 1");
      expect(textRows(without.stdout, "Story  Approved exceptions").rows).toEqual([
        HEADER,
        ["S-081", "0", "0", "0"],
        ["S-082", "0", "0", "0"],
        ["S-083", "0", "0", "0"],
      ]);
    },
    TIMEOUT,
  );
});
