// S-087: the gates of `spl check pr` judge what the merge of a pull request changes on the base
// branch's current commit: the lines that the size gate counts (AC1), the paths that the other
// gates list (AC2) and those that they do not (AC3). A branch that contains that commit gets
// today's output (AC4), and so does a pull request with no such merge, with one more line (AC5).
// Locked oracle: do not edit after the spec commit.
//
// Each test builds a git repository offline: `main`, and `topic`, the pull request's branch. In each
// history of the table the same files change, one or more for each gate. The test itself makes the
// merge with `git merge`, and puts it on top of `main` as one commit of a branch of its own: what
// the check says of that branch, which contains `main`, is what it must say of the pull request.
// `main`'s tip reaches the check as the event's `base.sha` in a clone with no `origin`, or as the
// clone's `refs/remotes/origin/main` with a merge base as `base.sha`, as in CI.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LABELS = ["oracle-change-approved", "judge-change-approved", "exception-approved"];
const SLOW = 240_000;
const ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s087-")));
  dirs.push(dir);
  return dir;
}
/** Runs git at `minute`: the dates decide which of two merge bases git names first. */
function attempt(dir: string, minute: number, args: string[]) {
  const date = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
  const env = { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  return spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
}
function at(dir: string, minute: number, ...args: string[]): string {
  const r = attempt(dir, minute, args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}
const git = (dir: string, ...args: string[]) => at(dir, 59, ...args);
const on = (dir: string, branch: string) => git(dir, "checkout", "-q", branch);
const merge = (dir: string, minute: number, rev: string) =>
  at(dir, minute, "merge", "-q", "--no-ff", "-m", "Merge", rev);

/** Files by path from the top: text, or null for no such file. */
type Files = Record<string, string | null>;
function commit(dir: string, minute: number, files: Files, subject = "feat(S-041): files") {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { recursive: true, force: true });
    if (text === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  at(dir, minute, "add", "-A");
  at(dir, minute, "commit", "-q", "--allow-empty", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

const RECORD = ".sprint/exceptions/X-001.md";
const JOB = ".github/workflows/ci.yml";
const SCRIPT = "action/run.sh";
const IMAGE = "bench/container/Dockerfile";
const SETUP = "tests/setup.ts";
const HELP = "tests/acceptance/help.ts";
const LOCKED = "tests/acceptance/S-042.alpha.test.ts";
const CODE = "src/core.ts";
const GUIDE = "docs/guide.md";
/** One file or more for each gate that lists paths, one that the size gate counts, one that not. */
const ALL = [RECORD, JOB, SCRIPT, IMAGE, SETUP, HELP, LOCKED, CODE, GUIDE];

/** 40 lines that name the file, with some of them replaced. */
const text = (path: string, edits: Record<number, string> = {}) =>
  Array.from({ length: 40 }, (_, i) => `${edits[i] ?? `// ${path} ${i}`}\n`).join("");
const each = (paths: string[], edits?: Record<number, string>): Files =>
  Object.fromEntries(paths.map((p) => [p, text(p, edits)]));

const CONFIG = "vitest.config.ts";
/** The setup file and, further down, in lines that the other branch can change, a global one. */
const config = (setup: string, global?: string) =>
  `export default {\n  test: {\n    setupFiles: ["${setup}"],\n    //\n    //\n    //\n    testTimeout: 60000,\n${global ? `    globalSetup: "${global}",\n` : ""}  },\n};\n`;
const WORKFLOW = ".sprint/workflow.yaml";
const workflow = (limit = 600, ...more: string[]) =>
  `version: 1\nstates:\n  - id: in_progress\ntransitions: []\noracle:\n  protected_paths:\n    - "tests/acceptance/**"\n${more.map((p) => `    - "${p}"\n`).join("")}#\n#\n#\nlimits:\n  max_pr_changed_lines: ${limit}\n`;
const STORY = `---\nid: S-041\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nscope:\n  include: ["src/**"]\n---\n\n- **AC1.** Given a, When b, Then c.\n`;

/** `main` with a project that holds every file above; `topic` is made there and checked out. */
function repo(more: Files = {}, prefix = ""): string {
  const dir = temp();
  at(dir, 0, "init", "-q", "-b", "main");
  const files: Files = {
    [WORKFLOW]: workflow(),
    ".sprint/stories/S-041.md": STORY,
    [CONFIG]: config("./tests/setup.ts"),
    ".nvmrc": "22\n",
    ...each(ALL.filter((p) => p !== LOCKED)),
    ...more,
  };
  const under = (all: Files) =>
    Object.fromEntries(Object.entries(all).map(([p, t]) => [`${prefix}${p}`, t]));
  commit(dir, 1, under(files), "chore: base");
  commit(dir, 2, under(each([LOCKED])), "test(S-042): lock");
  at(dir, 2, "checkout", "-q", "-b", "topic");
  return dir;
}

interface Gate {
  mark: string;
  head: string;
  /** The first quoted text of each listed line. */
  paths: string[];
}
interface Options {
  labels?: string[];
  /** The clone has no `origin`, and `base.sha` is main's tip. */
  alone?: boolean;
  baseSha?: string;
  prefix?: string;
  env?: Record<string, string>;
}
/** Runs the check on HEAD. */
function check(dir: string, options: Options = {}) {
  const { labels = [], alone = false, prefix = "", env = {} } = options;
  if (alone) attempt(dir, 0, ["update-ref", "-d", "refs/remotes/origin/main"]);
  else git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const named = alone ? ["rev-parse", "main"] : ["merge-base", "main", "HEAD"];
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: labels.map((name) => ({ name })),
    base: { ref: "main", sha: options.baseSha ?? git(dir, ...named) },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
  };
  const event = join(temp(), "event.json");
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", join(dir, prefix), "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...ENV, ...env } });
  const gates = new Map<string, Gate>();
  let gate: Gate | undefined;
  for (const line of r.stdout.split("\n")) {
    const [, mark = "", name = "", head = ""] = /^(\S) ([a-z]+): (.*)$/.exec(line) ?? [];
    if (name) {
      gate = { mark, head, paths: [] };
      gates.set(name, gate);
    }
    const path = /^ {6}("(?:[^"\\]|\\.)*"(?:: "[^"]*")?)/.exec(line)?.[1];
    if (path) gate?.paths.push(path);
  }
  /** What the gate lists, sorted: nothing when it is not printed. */
  const paths = (name: string) => [...(gates.get(name)?.paths ?? [])].sort();
  /** The lines of code that the size gate counts. */
  const code = Number(/^(\d+) changed lines of code/.exec(gates.get("size")?.head ?? "")?.[1]);
  return { status: r.status, out: r.stdout, err: r.stderr, gates, paths, code };
}
type Result = ReturnType<typeof check>;
const quoted = (...paths: string[]) => paths.map((p) => JSON.stringify(p)).sort();
const NOT_USED = /merge's result was not used/;

/** Checks out a branch whose one commit, on top of `main`, holds what `git merge` makes of both. */
function asOneCommit(dir: string): void {
  git(dir, "checkout", "-q", "--detach", "main");
  merge(dir, 50, "topic");
  const tree = git(dir, "rev-parse", "HEAD^{tree}");
  git(dir, "checkout", "-q", "-B", "one", git(dir, "commit-tree", "-p", "main", "-m", "one", tree));
}

/** `topic` and `main` have each merged one commit of the other: `mine`, made at `minute`. */
function crossed(dir: string, minute: number, main: Files): void {
  const mine = commit(dir, minute, { "docs/mine.md": "mine\n" });
  on(dir, "main");
  const theirs = commit(dir, 10, main, "chore: main");
  merge(dir, 20, mine);
  on(dir, "topic");
  merge(dir, 21, theirs);
  const both = git(dir, "merge-base", "--all", "main", "HEAD").split("\n");
  expect(both.sort()).toEqual([mine, theirs].sort());
}

// ---------------------------------------------------------------------------------------------
/** What the gates say of a history: the paths that they list, and the lines of code. */
interface Says {
  exceptions: string[];
  workflow: string[];
  trusted: string[];
  /** The Vitest options that the trusted gate names (S-065). */
  options?: string[];
  /** The locked files among those that the oracle gate lists. */
  oracle: string[];
  code: number;
}
const RENAMED: Record<string, string> = {
  [RECORD]: ".sprint/exceptions/X-007.md",
  [JOB]: ".github/workflows/main.yml",
  [SCRIPT]: "action/steps/start.sh",
  [IMAGE]: "bench/container/Containerfile",
  [SETUP]: "tests/prepare.ts",
  [HELP]: "tests/acceptance/helper.ts",
  [LOCKED]: "tests/acceptance/S-042.omega.test.ts",
  [CODE]: "src/kernel.ts",
  [GUIDE]: "src/guide.txt",
};
const all = (code: number): Says => ({
  exceptions: [RECORD],
  workflow: [JOB, SCRIPT, IMAGE],
  trusted: [JOB, SCRIPT, SETUP],
  oracle: [HELP, LOCKED],
  code,
});
const NONE: Says = { exceptions: [], workflow: [], trusted: [], oracle: [], code: 0 };

const HISTORIES: [string, (dir: string) => void, Says][] = [
  [
    "each branch changed other lines of the same files",
    (dir) => {
      commit(dir, 5, each(ALL, { 30: "branch" }));
      on(dir, "main");
      commit(dir, 6, each(ALL, { 5: "main", 6: "main" }), "chore: main");
    },
    // One line out and one in, in each of the four files of code.
    all(8),
  ],
  [
    "the base branch gave the files other names",
    (dir) => {
      commit(dir, 5, each(ALL, { 30: "branch" }));
      on(dir, "main");
      const moved = Object.entries(RENAMED).flatMap(([was, is]): [string, string | null][] => [
        [was, null],
        [is, text(was, { 5: "main" })],
      ]);
      const files = { ...Object.fromEntries(moved), [CONFIG]: config("./tests/prepare.ts") };
      commit(dir, 6, files, "chore: other names");
    },
    {
      exceptions: [".sprint/exceptions/X-007.md"],
      workflow: [
        ".github/workflows/main.yml",
        "action/steps/start.sh",
        "bench/container/Containerfile",
      ],
      trusted: [".github/workflows/main.yml", "action/steps/start.sh", "tests/prepare.ts"],
      oracle: ["tests/acceptance/helper.ts", "tests/acceptance/S-042.omega.test.ts"],
      // Also the file that was under docs/ and is now code.
      code: 10,
    },
  ],
  [
    "the branch gave the files other names, and the base branch changed them",
    (dir) => {
      const moved = Object.entries(RENAMED).flatMap(([was, is]): [string, string | null][] => [
        [was, null],
        [is, text(was)],
      ]);
      commit(dir, 5, { ...Object.fromEntries(moved), [CONFIG]: config("./tests/prepare.ts") });
      on(dir, "main");
      commit(dir, 6, each(ALL, { 5: "main" }), "chore: main");
    },
    {
      exceptions: [RECORD, RENAMED[RECORD] ?? ""],
      workflow: [JOB, SCRIPT, IMAGE].flatMap((p) => [p, RENAMED[p] ?? ""]),
      trusted: [...[JOB, SCRIPT, SETUP].flatMap((p) => [p, RENAMED[p] ?? ""]), CONFIG],
      options: [`"${CONFIG}": "test.setupFiles"`],
      oracle: [HELP, LOCKED].flatMap((p) => [p, RENAMED[p] ?? ""]),
      // Four files out and in again, one from docs/ in, and a line of the configuration.
      code: 362,
    },
  ],
  [
    "the base branch moved plain files to where the gates look",
    (dir) => {
      commit(dir, 5, { "a/one": text("a/one", { 30: "b" }), "a/two": text("a/two", { 30: "b" }) });
      on(dir, "main");
      const files = {
        ...{ "a/one": null, "a/two": null },
        [`${dirname(JOB)}/one.yml`]: text("a/one"),
        [`${dirname(LOCKED)}/two.ts`]: text("a/two"),
      };
      commit(dir, 6, files, "chore: move");
    },
    {
      ...NONE,
      workflow: [`${dirname(JOB)}/one.yml`],
      trusted: [`${dirname(JOB)}/one.yml`],
      oracle: ["tests/acceptance/two.ts"],
      code: 2,
    },
  ],
  ...([5, 15] as const).map((minute): [string, (dir: string) => void, Says] => [
    `each has merged the other, and the branch changes the files again (${minute})`,
    (dir) => {
      // Half of the files changed on main, half gone: the branch puts all of them back.
      const gone: Files = { [RECORD]: null, [SCRIPT]: null, [HELP]: null, [CODE]: null };
      crossed(dir, minute, { ...each(ALL, { 5: "main" }), ...gone });
      commit(dir, 30, each(ALL));
    },
    // SCRIPT and CODE again, and one line out and one in for JOB and IMAGE.
    all(84),
  ]),
  ...([5, 15] as const).map((minute): [string, (dir: string) => void, Says] => [
    `each has merged the other, and only the base branch changed the files (${minute})`,
    (dir) => {
      const own = ALL.filter((p) => p !== LOCKED && p !== HELP);
      crossed(dir, minute, { ...each(own, { 5: "main" }), ".nvmrc": "24\n" });
      commit(dir, 30, { "src/new.ts": "export {};\n" });
      on(dir, "main");
      commit(dir, 31, { ...each(own, { 5: "main", 9: "main" }), [WORKFLOW]: workflow(500) });
    },
    { ...NONE, code: 1 },
  ]),
  [
    "the branch has merged the base branch, and changes the files again",
    (dir) => {
      const gone: Files = { [RECORD]: null, [SCRIPT]: null, [HELP]: null, [CODE]: null };
      on(dir, "main");
      commit(dir, 5, { ...each(ALL, { 5: "main" }), ...gone, "src/main.ts": "main\n" });
      on(dir, "topic");
      merge(dir, 6, "main");
      commit(dir, 7, each(ALL));
    },
    all(84),
  ],
  [
    "the branch has merged the base branch, which changed the files",
    (dir) => {
      const own = ALL.filter((p) => p !== LOCKED && p !== HELP);
      on(dir, "main");
      commit(dir, 5, { ...each(own, { 5: "main" }), ".nvmrc": "24\n", "src/main.ts": "main\n" });
      on(dir, "topic");
      merge(dir, 6, "main");
      commit(dir, 7, { "src/new.ts": "export {};\n" });
    },
    { ...NONE, code: 1 },
  ],
  [
    "both branches made the same change",
    (dir) => {
      const own = ALL.filter((p) => p !== LOCKED && p !== HELP);
      const same = { ...each(own, { 5: "both" }), ".nvmrc": "24\n", "src/both.ts": "both\n" };
      commit(dir, 5, { ...same, "src/new.ts": "export {};\n" });
      on(dir, "main");
      commit(dir, 6, { ...same, "docs/more.md": "more\n" }, "chore: main");
    },
    { ...NONE, code: 1 },
  ],
];

describe("S-087 AC1, AC2, AC3: the gates judge what the merge changes on the base branch", () => {
  for (const [what, history, says] of HISTORIES) {
    it(
      `as for a branch with that change alone: ${what}`,
      () => {
        const dir = repo({ "a/one": text("a/one"), "a/two": text("a/two") });
        const start = git(dir, "rev-parse", "HEAD");
        history(dir);
        on(dir, "topic");
        const listing = (r: Result) => ({
          exceptions: r.paths("exceptions"),
          workflow: r.paths("workflow"),
          trusted: r.paths("trusted"),
          code: r.code,
        });
        const expected = {
          exceptions: quoted(...says.exceptions),
          workflow: quoted(...says.workflow),
          trusted: [...quoted(...says.trusted), ...(says.options ?? [])].sort(),
          code: says.code,
        };
        // The event names the merge base, the commit where the branch began, or `main`'s tip.
        for (const way of [{}, { baseSha: start }, { alone: true }]) {
          const r = check(dir, way);
          expect(listing(r), r.out + r.err).toEqual(expected);
          expect(r.out).not.toMatch(NOT_USED);
          // The oracle gate also lists what today's rule does, under the names that HEAD has.
          for (const path of quoted(...says.oracle))
            expect(r.paths("oracle"), r.out).toContain(path);
          if (says.oracle.length === 0) expect(r.gates.get("oracle")?.mark, r.out).toBe("✓");
          // Each gate asks for its own label, and only when it lists something.
          const asks = { oracle: says.oracle, trusted: says.trusted, exceptions: says.exceptions };
          for (const [name, paths] of Object.entries(asks)) {
            const mark = r.gates.get(name)?.mark ?? "✓";
            expect(mark, `${name}: ${r.out}`).toBe(paths.length > 0 ? "✗" : "✓");
          }
          const any = Object.values(asks).some((paths) => paths.length > 0);
          expect(r.status, r.out).toBe(any ? 1 : 0);
        }
        expect(check(dir, { labels: LABELS }).status).toBe(0);
        asOneCommit(dir);
        expect(listing(check(dir))).toEqual(expected);
      },
      SLOW,
    );
  }
});

// ---------------------------------------------------------------------------------------------
/** `main` goes on: it changes the file `docs/later.md`, and `files`. `topic` is checked out. */
function later(dir: string, files: Files = {}, minute = 40): string {
  on(dir, "main");
  const tip = commit(dir, minute, { "docs/later.md": "later\n", ...files }, "chore: later");
  on(dir, "topic");
  return tip;
}

describe("S-087 AC1: ADR 0009's rules hold for the merge's result", () => {
  it("counts a binary file by its size, and the line breaks that git does not count", () => {
    const dir = repo({ "src/breaks.ts": text("src/breaks.ts") });
    const breaks = (edits: Record<number, string>) => text("src/breaks.ts", edits);
    commit(dir, 5, {
      "src/data.bin": `\0${"x".repeat(399)}`,
      "src/breaks.ts": breaks({ 30: "a\u2028b\rc" }),
    });
    later(dir, { "src/breaks.ts": breaks({ 5: "main" }) });
    // 400 bytes are 10 lines; one line out and three in.
    const r = check(dir);
    expect(r.code, r.out + r.err).toBe(14);
    expect(r.out).toContain('"src/data.bin" (binary, counted as 10 lines)');
  });

  it("takes the attributes of the base branch's current commit, not the branch's own", () => {
    const dir = repo();
    commit(dir, 5, { ".gitattributes": "*.ts binary\n", "src/a.ts": text("src/a.ts") });
    later(dir);
    expect(check(dir).code).toBe(41);
    later(dir, { "src/.gitattributes": "*.ts -diff\n" }, 41);
    const r = check(dir);
    // The base branch marks the file now: one line, next to the one of `.gitattributes`.
    expect(r.code, r.out + r.err).toBe(2);
  });

  it("fails over the limit with what the merge changes, and only then", () => {
    for (const [limit, mark] of [
      [40, "✓"],
      [39, "✗"],
    ] as const) {
      const dir = repo({ [WORKFLOW]: workflow(limit) });
      crossed(dir, 5, { [CODE]: null });
      commit(dir, 30, each([CODE]));
      const r = check(dir);
      expect(r.gates.get("size")?.mark, r.out).toBe(mark);
      expect(r.code).toBe(40);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-087 AC2: the locked files", () => {
  const STRENGTHEN = "test(S-042): strengthen the oracle with reviewer-written acceptance tests";
  const OWN = "tests/acceptance/S-041.own.test.ts";
  const STRICT = "tests/acceptance/S-042.alpha-strict.test.ts";
  const PLAIN = "tests/acceptance/S-042.beta.test.ts";

  it(
    "takes a story's spec commit and a valid strengthen commit, as today",
    () => {
      for (const way of ["behind", "crossed"]) {
        const dir = repo();
        if (way === "crossed") crossed(dir, 5, { [CODE]: text(CODE, { 5: "main" }) });
        commit(dir, 30, each([OWN]), "test(S-041): lock");
        commit(dir, 31, each([STRICT]), STRENGTHEN);
        commit(dir, 32, { "src/a.ts": "a\n" });
        later(dir, { [JOB]: text(JOB, { 5: "main" }) });
        const r = check(dir);
        expect(r.status, `${way}: ${r.out}${r.err}`).toBe(0);
        expect(r.gates.get("oracle")?.head).toBe("no locked file changed");
        expect(r.out).not.toMatch(NOT_USED);
        // The same commits, and one more file that no such commit adds.
        commit(dir, 33, each([PLAIN]), "test(S-042): more");
        const more = check(dir);
        expect(more.status, way).toBe(1);
        expect(more.paths("oracle")).toEqual(quoted(PLAIN));
      }
    },
    SLOW,
  );

  it("lists a file that a spec commit adds and that the merge leaves otherwise", () => {
    const dir = repo({ "a/one": text("a/one") });
    // To git the branch gives a file of `main` another name, and `main` changes that file.
    commit(dir, 5, { "a/one": null, [OWN]: text("a/one") }, "test(S-041): lock");
    later(dir, { "a/one": text("a/one", { 5: "main" }) });
    const r = check(dir);
    expect(r.status, r.out + r.err).toBe(1);
    expect(r.paths("oracle")).toEqual(quoted(OWN));
  });

  it("lists each one that the merge brings to a base branch set back to an earlier commit", () => {
    const dir = repo();
    on(dir, "main");
    const files = [RECORD, JOB, SETUP, HELP, LOCKED, CODE];
    const start = git(dir, "rev-parse", "HEAD");
    const left = commit(dir, 5, each(files, { 5: "main" }), "chore: main");
    on(dir, "topic");
    git(dir, "merge", "-q", "--ff-only", "main");
    commit(dir, 6, { "docs/mine.md": "mine\n" });
    git(dir, "branch", "-f", "main", start);
    for (const baseSha of [start, left]) {
      const r = check(dir, { baseSha });
      expect(r.paths("oracle"), r.out + r.err).toEqual(quoted(HELP, LOCKED));
      expect(r.paths("exceptions")).toEqual(quoted(RECORD));
      expect(r.paths("trusted")).toEqual(quoted(JOB, SETUP));
      expect(r.paths("workflow")).toEqual(quoted(JOB));
      expect(r.code).toBe(4);
    }
  });

  it("still lists a locked file that was changed and restored", () => {
    const dir = repo();
    commit(dir, 5, { [LOCKED]: text(LOCKED, { 30: "branch" }) });
    commit(dir, 6, each([LOCKED]));
    later(dir);
    expect(check(dir).paths("oracle")).toEqual(quoted(LOCKED));
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-087 AC2, AC3: what the judge trusts, and the rest of the notice", () => {
  it("reads the setup files that the base branch's current commit and the result name", () => {
    const [a, b, c] = ["tests/a.ts", "tests/b.ts", "tests/c.ts"];
    const dir = repo(each([a, b, c]));
    // The branch names another file than SETUP, and the base branch one more, in another place.
    commit(dir, 5, {
      ...each([a, b, c, SETUP], { 30: "branch" }),
      [CONFIG]: config("./tests/a.ts"),
    });
    later(dir, { [CONFIG]: config("./tests/setup.ts", "./tests/b.ts") });
    for (const alone of [false, true]) {
      const r = check(dir, { alone });
      expect(r.out, r.err).not.toMatch(NOT_USED);
      const option = `"${CONFIG}": "test.setupFiles"`;
      expect(r.paths("trusted"), r.out).toEqual([...quoted(a, b, CONFIG, SETUP), option].sort());
    }
  });

  it("lists the keys that the merge changes, not the base branch's own", () => {
    const dir = repo({ "spec/x.txt": "x\n" });
    commit(dir, 5, { [WORKFLOW]: workflow(300) });
    later(dir, { [WORKFLOW]: workflow(600, "spec/**"), ".nvmrc": "24\n" });
    const r = check(dir);
    expect(r.paths("trusted"), r.out).toEqual([`"${WORKFLOW}": "limits.max_pr_changed_lines"`]);
  });

  it(
    "names the test runner's packages that the merge changes, not the base branch's own",
    () => {
      const entry = (name: string, version: string) => ({
        version,
        resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
        integrity: `sha512-${"A".repeat(86)}==`,
      });
      const lock = (vite: string, vitest: string) => {
        const packages = {
          "node_modules/vite": entry("vite", vite),
          "node_modules/vitest": entry("vitest", vitest),
        };
        return `${JSON.stringify({ lockfileVersion: 3, packages }, null, 2)}\n`;
      };
      for (const way of ["behind", "crossed"]) {
        const dir = repo({ "package-lock.json": lock("1.0.0", "1.0.0") });
        if (way === "crossed") crossed(dir, 5, { "package-lock.json": lock("2.0.0", "1.0.0") });
        commit(dir, 30, {
          "package-lock.json": lock(way === "crossed" ? "2.0.0" : "1.0.0", "3.0.0"),
        });
        later(dir, { "package-lock.json": lock("2.0.0", "1.0.0") });
        const r = check(dir);
        expect(r.paths("workflow"), r.out).toEqual(['"package-lock.json: node_modules/vitest"']);
        expect(r.out).toContain('"package-lock.json: node_modules/vitest" (changed)');
      }
    },
    SLOW,
  );

  it("judges a project in a folder", () => {
    const dir = repo({}, "app/");
    const files = [RECORD, SETUP, HELP, CODE];
    const under = (edits: Record<number, string>) =>
      Object.fromEntries(files.map((p) => [`app/${p}`, text(p, edits)]));
    commit(dir, 5, { ...under({ 30: "branch" }), "src/outside.ts": "outside\n" });
    const names = Object.fromEntries(
      files.flatMap((p) => [
        [`app/${p}`, null],
        [`app/${RENAMED[p]}`, text(p)],
      ]),
    );
    later(dir, { ...names, [`app/${CONFIG}`]: config("./tests/prepare.ts") });
    const r = check(dir, { prefix: "app/" });
    expect(r.paths("exceptions"), r.out + r.err).toEqual(quoted(`app/${RENAMED[RECORD]}`));
    expect(r.paths("trusted")).toEqual(quoted(`app/${RENAMED[SETUP]}`));
    expect(r.paths("oracle")).toContain(JSON.stringify(RENAMED[HELP]));
    expect(r.code).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-087: the merge is the one of git's defaults", () => {
  it("uses no attribute of the branch, and no setting of the clone", () => {
    const dir = repo({ [GUIDE]: null, "notes/a.txt": "one\ntwo\n" });
    // With these the merge of CODE would be a conflict, and that of the notes none.
    commit(dir, 5, {
      ".gitattributes": "*.ts merge=binary\n*.txt merge=union\n",
      [CODE]: text(CODE, { 30: "branch" }),
    });
    later(dir, { [CODE]: null, "src/kernel.ts": text(CODE, { 5: "main" }) });
    git(dir, "config", "merge.renames", "false");
    git(dir, "config", "diff.renames", "false");
    const r = check(dir);
    expect(r.out, r.err).not.toMatch(NOT_USED);
    expect(r.code).toBe(4);
    commit(dir, 6, { "notes/a.txt": "one\nbranch\n" });
    later(dir, { "notes/a.txt": "one\nmain\n" }, 41);
    expect(check(dir).out).toMatch(NOT_USED);
  });

  it("starts no merge driver", () => {
    const dir = repo({ ".gitattributes": "* merge=own\n" });
    const mark = join(temp(), "ran");
    git(dir, "config", "merge.own.driver", `touch ${mark}`);
    git(dir, "config", "merge.default", "own");
    writeFileSync(join(dir, ".git/info/attributes"), "* merge=own\n");
    commit(dir, 5, { [CODE]: text(CODE, { 30: "branch" }) });
    later(dir, { [CODE]: text(CODE, { 5: "main" }) });
    const r = check(dir);
    expect(r.code, r.out + r.err).toBe(2);
    expect(r.out).not.toMatch(NOT_USED);
    expect(existsSync(mark)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-087 AC4: a branch that contains the base branch's current commit", () => {
  it("gets today's lines", () => {
    const dir = repo();
    later(dir, { ...each([JOB, CODE], { 5: "main" }), [WORKFLOW]: workflow(500) });
    commit(dir, 41, { "docs/mine.md": "mine\n" });
    merge(dir, 42, "main");
    const edits = { ...each([RECORD, SETUP, HELP]), ...each([JOB, CODE], { 5: "main" }) };
    const files = Object.entries(edits).map(([p, t]) => [p, t?.replace(/ 30\n/, " branch\n")]);
    commit(dir, 43, { ...Object.fromEntries(files), "docs/guide.md": null });
    const by = git(dir, "rev-parse", "--short=7", "main");
    expect(git(dir, "merge-base", "main", "HEAD")).toBe(git(dir, "rev-parse", "main"));
    for (const alone of [false, true]) {
      const r = check(dir, { alone });
      expect(r.status, r.err).toBe(1);
      expect(r.out.split("\n"), by).toEqual([
        "✗ oracle: locked files changed without the label oracle-change-approved:",
        `      "${HELP}" (a file that belongs to no story)`,
        "✓ size: 4 changed lines of code (limit 500: limits.max_pr_changed_lines, the smaller of the merge base and HEAD)",
        "    47 changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)",
        "✓ story: references S-041",
        "! workflow: the pull request changes the job that judges it; review these files with care:",
        `      "${JOB}"`,
        "✗ trusted: files or keys the judge trusts changed, without the label judge-change-approved:",
        `      "${JOB}" (how the locked tests run)`,
        `      "${SETUP}" (a setup file of the merge base's Vitest configuration)`,
        "✗ exceptions: files under .sprint/exceptions/ changed without the label exception-approved (a maintainer reviews each one and sets the label):",
        `      "${RECORD}"`,
        "",
      ]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-087 AC5: a pull request with no merge to judge", () => {
  /** Expects today's lines, and one more that says why. */
  function today(dir: string, why: RegExp, lines: (by: string) => string[], status: number) {
    const r = check(dir);
    const shown = r.out.split("\n").filter((l) => l !== "");
    const more = shown.filter((l) => NOT_USED.test(l));
    expect(more, r.out + r.err).toHaveLength(1);
    expect(more[0]).toMatch(why);
    expect(more[0]).not.toMatch(/^✓/);
    const by = git(dir, "rev-parse", "main").slice(0, 7);
    expect(shown.filter((l) => !NOT_USED.test(l))).toEqual(lines(by));
    expect(r.status).toBe(status);
    expect(r.err).toBe("");
  }
  const size = (by: string, code: number, not: number, limit = 600) => [
    `${code > limit ? "✗" : "✓"} size: ${code} changed lines of code (${code > limit ? "over the " : ""}limit ${code > limit ? "of " : ""}${limit}: limits.max_pr_changed_lines, the smaller of the merge base and HEAD, of base branch (${by}); set by base branch and merge base and HEAD)`,
    `    ${not} changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)`,
  ];
  const NO_JOB = "✓ workflow: no change to .github/workflows/ or action/";

  const conflicts: [string, Files, Files, number, number][] = [
    ["the same line", each([CODE], { 5: "branch" }), each([CODE], { 5: "main" }), 2, 0],
    [
      "a file that one changed and one removed",
      { [CODE]: null },
      each([CODE], { 5: "main" }),
      40,
      0,
    ],
    ["a file that both added", { "src/n.ts": "a\n" }, { "src/n.ts": "b\nc\n" }, 1, 0],
    [
      "a file with the attribute merge=union on both branches",
      { ".sprint/ledger.jsonl": "1\n2\n" },
      { ".sprint/ledger.jsonl": "1\n3\n" },
      0,
      1,
    ],
  ];
  for (const [what, mine, theirs, code, not] of conflicts) {
    it(`prints today's lines and why, for a conflict in ${what}`, () => {
      const dir = repo({
        ".gitattributes": "*.jsonl merge=union\n",
        ".sprint/ledger.jsonl": "1\n",
      });
      commit(dir, 5, mine);
      later(dir, { ...theirs, [JOB]: text(JOB, { 5: "main" }) });
      today(
        dir,
        /conflict/,
        (by) => [
          "✓ oracle: no locked file changed",
          ...size(by, code, not),
          "✓ story: references S-041",
          NO_JOB,
        ],
        0,
      );
    });
  }

  it("lets no gate pass because of it", () => {
    const dir = repo({ [WORKFLOW]: workflow(30) });
    // RECORD and .nvmrc are as the base branch has them, and CODE is the conflict.
    commit(dir, 5, { ...each([CODE], { 5: "branch" }), [RECORD]: null, ".nvmrc": "24\n" });
    commit(dir, 6, { [IMAGE]: null, [HELP]: null });
    later(dir, { ...each([CODE], { 5: "main" }), [RECORD]: null, ".nvmrc": "24\n" });
    today(
      dir,
      /conflict/,
      (by) => [
        "✗ oracle: locked files changed without the label oracle-change-approved:",
        `      "${HELP}" (a file that belongs to no story)`,
        ...size(by, 44, 80, 30),
        "✓ story: references S-041",
        "! workflow: the pull request changes the benchmark workflow or its container, which run with the pilot's key; review these files with care:",
        `      "${IMAGE}"`,
        "✗ trusted: files or keys the judge trusts changed, without the label judge-change-approved:",
        '      ".nvmrc" (Node version)',
        "✗ exceptions: files under .sprint/exceptions/ changed without the label exception-approved (a maintainer reviews each one and sets the label):",
        `      "${RECORD}"`,
      ],
      1,
    );
  });

  it("still compares with each merge base", () => {
    for (const minute of [5, 15]) {
      const dir = repo();
      crossed(dir, minute, { ...each([JOB, SETUP], { 5: "main" }), [RECORD]: null });
      commit(dir, 30, { ...each([JOB, SETUP, RECORD]), "src/n.ts": "a\n" });
      later(dir, { "src/n.ts": "b\n" });
      const r = check(dir);
      expect(r.out).toMatch(NOT_USED);
      expect(r.paths("workflow"), r.out).toEqual(quoted(JOB));
      expect(r.paths("trusted")).toEqual(quoted(JOB, SETUP));
      expect(r.paths("exceptions")).toEqual(quoted(RECORD));
    }
  });

  it("tells a conflict from a clone that lacks what the merge reads", () => {
    const dir = repo();
    commit(dir, 5, each([CODE], { 30: "branch" }));
    later(dir, each([CODE], { 5: "main" }));
    expect(check(dir).out).not.toMatch(NOT_USED);
    const blob = git(dir, "rev-parse", `main:${CODE}`);
    rmSync(join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    today(
      dir,
      /^(?!.*conflict).*not used\W+\w/,
      (by) => [
        "✓ oracle: no locked file changed",
        ...size(by, 2, 0),
        "✓ story: references S-041",
        NO_JOB,
      ],
      0,
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-087 AC6: how many git processes the command starts", () => {
  /** The first `git` on the PATH, which the counting one stands before. */
  const program = () => {
    for (const folder of (ENV.PATH ?? "").split(delimiter).filter((f) => f.startsWith("/"))) {
      try {
        accessSync(join(folder, "git"), constants.X_OK);
        return join(folder, "git");
      } catch {}
    }
    throw new Error("no git on the PATH");
  };
  /** How many the build of 85083f2 starts for this repository. */
  const AT_85083F2 = 520;

  it(
    "starts fewer than at 85083f2 for ten merge bases and 300 locked files",
    () => {
      const names = Array.from(
        { length: 300 },
        (_, i) => `tests/acceptance/S-${100 + i}.a.test.ts`,
      );
      const dir = repo(each(names, {}));
      const sides = Array.from({ length: 10 }, (_, i) => `side-${i}`);
      for (const [i, side] of sides.entries()) {
        git(dir, "checkout", "-q", "-b", side, "topic");
        commit(dir, 3 + i, { [`docs/${side}.md`]: "side\n", [`src/${side}.ts`]: "side\n" });
      }
      for (const [i, branch] of ["main", "topic"].entries()) {
        on(dir, branch);
        for (const [n, side] of sides.entries()) merge(dir, 20 + 10 * i + n, side);
      }
      commit(dir, 45, { [CODE]: text(CODE, { 30: "branch" }) });
      expect(git(dir, "merge-base", "--all", "main", "HEAD").split("\n")).toHaveLength(10);

      const bin = temp();
      const log = join(bin, "log");
      writeFileSync(log, "");
      const script = `#!/bin/sh\necho x >> '${log}'\nexec '${program()}' "$@"\n`;
      writeFileSync(join(bin, "git"), script);
      chmodSync(join(bin, "git"), 0o755);
      const r = check(dir, { env: { PATH: `${bin}${delimiter}${ENV.PATH}` } });
      expect(r.status, r.out + r.err).toBe(0);
      const started = readFileSync(log, "utf8").split("\n").length - 1;
      expect(started).toBeGreaterThan(20);
      expect(started).toBeLessThan(AT_85083F2);
      expect(r.code).toBe(2);
    },
    SLOW,
  );
});
