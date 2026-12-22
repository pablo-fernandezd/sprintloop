// S-068: `spl check pr` judges a pull request by the rules of the merge base, of the event's
// `base.sha`, of the base branch's current commit and of HEAD together (AC1), knows the stories locked on the base branch after the
// pull request branched (AC2), and asks for a label for each change to the exception records (AC3).
// Locked oracle: do not edit after the spec commit.
//
// Each test builds a git repository offline: `main` with a project, `topic` branched from it, then
// commits on both. `main`'s tip reaches the check in one of two ways: as the event's `base.sha`, in
// a clone with no `origin`; or, as in CI, as the clone's `refs/remotes/origin/main`, with the merge
// base as the event's `base.sha`. The tests read exit codes, the gate lines, and the paths listed under each gate.
import { spawnSync } from "node:child_process";
import {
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
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const ORACLE_LABEL = "oracle-change-approved";
const RECORD_LABEL = "exception-approved";
const STRENGTHEN = (id: string) =>
  `test(${id}): strengthen the oracle with reviewer-written acceptance tests`;
const DEFAULT_PATHS = ["tests/acceptance/**", "tests/fixtures/locked/**"];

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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s068-")));
  dirs.push(dir);
  return dir;
}
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Files by path from the top: text, a link's target, or null to delete. */
type Files = Record<string, string | { link: string } | null>;
function commit(dir: string, subject: string, files: Files): string {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { recursive: true, force: true });
    if (content === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    if (typeof content === "string") writeFileSync(full, content);
    else symlinkSync(content.link, full);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}
const on = (dir: string, branch: string) => git(dir, "checkout", "-q", branch);
/** Commits on main as a story does: on a branch of its own, merged with a merge commit. */
function mergeIntoMain(dir: string, subject: string, files: Files): string {
  on(dir, "main");
  git(dir, "checkout", "-q", "-b", "side");
  commit(dir, subject, files);
  on(dir, "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge side", "side");
  git(dir, "branch", "-q", "-D", "side");
  return git(dir, "rev-parse", "HEAD");
}

const story = (id: string) =>
  `---\nid: ${id}\ntitle: "Fixture ${id}"\nepic: E1\nstatus: in_progress\nrisk: low\nscope:\n  include: ["src/**"]\n---\n\n- **AC1.** Given a, When b, Then c.\n`;
const workflow = (limit: number | string = 600, paths: string[] = DEFAULT_PATHS) =>
  [
    "version: 1",
    "states:",
    "  - id: in_progress",
    "transitions: []",
    "oracle:",
    "  protected_paths:",
    ...paths.map((p) => `    - ${JSON.stringify(p)}`),
    "limits:",
    `  max_pr_changed_lines: ${limit}`,
    "",
  ].join("\n");
const code = (n: number) =>
  Array.from({ length: n }, (_, i) => `export const v${i} = ${i};\n`).join("");
const CASE = "it('case', () => {});\n";

const CONFIG = ".sprint/workflow.yaml";
const RECORD = ".sprint/exceptions/X-001.md";

/** `main` with a project that locks S-042 and holds one record; `topic` is checked out. */
function repo({ prefix = "", base = {} as Files, config = workflow() as string | null } = {}) {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  const at = (files: Files): Files =>
    Object.fromEntries(Object.entries(files).map(([p, c]) => [`${prefix}${p}`, c]));
  commit(
    dir,
    "chore: base",
    at({
      ...(config === null ? {} : { [CONFIG]: config }),
      ".sprint/stories/S-041.md": story("S-041"),
      [RECORD]: "record one\n",
      "src/core.ts": "export {};\n",
      "docs/notes.md": "notes\n",
      ...base,
    }),
  );
  commit(dir, "test(S-042): lock", at({ "tests/acceptance/S-042.alpha.test.ts": CASE }));
  git(dir, "checkout", "-q", "-b", "topic");
  return dir;
}

/** How the check learns of the base branch's tip, and the size line's name for that commit. */
type Way = "base.sha" | "base branch";
const WAYS: Way[] = ["base.sha", "base branch"];

interface Event {
  labels?: string[];
  baseSha?: string;
  /** The event's `base.ref`; null for an event without one. */
  baseRef?: unknown;
  prefix?: string;
  way?: Way;
}
interface Gate {
  mark: string;
  head: string;
  /** The paths listed, each from its quoted form. */
  paths: string[];
  text: string;
}
function check(dir: string, options: Event = {}) {
  const { labels = [], baseRef = "main", prefix = "", way = "base.sha" } = options;
  on(dir, "topic");
  if (way === "base branch") git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const revision = way === "base branch" ? ["merge-base", "main", "HEAD"] : ["rev-parse", "main"];
  const baseSha = options.baseSha ?? git(dir, ...revision);
  const event = join(temp(), "event.json");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: labels.map((name) => ({ name })),
    base: { ...(baseRef === null ? {} : { ref: baseRef }), sha: baseSha },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
  };
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", join(dir, prefix), "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const gates = new Map<string, Gate>();
  let gate: Gate | undefined;
  for (const line of r.stdout.split("\n")) {
    const start = /^(\S) ([a-z]+): (.*)$/.exec(line);
    if (start) {
      const [, mark = "", name = "", head = ""] = start;
      gate = { mark, head, paths: [], text: line };
      gates.set(name, gate);
    } else if (gate && line !== "") {
      gate.text += `\n${line}`;
      const quoted = /^ {6}("(?:[^"\\]|\\.)*")/.exec(line)?.[1];
      if (quoted) gate.paths.push(quoted);
    }
  }
  return { code: r.status, out: r.stdout, err: r.stderr, gates };
}
type Result = ReturnType<typeof check>;
const quoted = (...paths: string[]) => paths.map((p) => JSON.stringify(p)).sort();
/** Expects the gate `name` to have the mark and to list exactly `paths`. */
function lists(r: Result, name: string, mark: "✓" | "✗", paths: string[]) {
  const gate = r.gates.get(name);
  expect(gate?.mark, r.out + r.err).toBe(mark);
  expect([...(gate?.paths ?? [])].sort()).toEqual(quoted(...paths));
}
const passes = (r: Result) => expect(r.code, r.out + r.err).toBe(0);
/** The commits that the size line says set the limit, and the limit it shows. */
function limitOf(r: Result) {
  const head = r.gates.get("size")?.head ?? "";
  const from = /set by ([^)]*)\)/.exec(head)?.[1]?.split(" and ").sort();
  return { limit: Number(/limit (?:of )?(\d+)/.exec(head)?.[1]), from };
}

// ---------------------------------------------------------------------------------------------
describe("S-068 AC1: the rules of the merge base, the base branch and HEAD count together", () => {
  it.each(WAYS)(
    "protects the paths that the base branch protected after the pull request branched (%s)",
    (way) => {
      for (const folder of ["tests/contract", "spec/golden"]) {
        const dir = repo({ base: { [`${folder}/common.txt`]: "a\n", "spec/open.txt": "a\n" } });
        commit(dir, "feat(S-041): data", {
          [`${folder}/common.txt`]: "b\n",
          "spec/open.txt": "b\n",
        });
        passes(check(dir, { way }));
        on(dir, "main");
        commit(dir, "chore: protect more", {
          [CONFIG]: workflow(600, [...DEFAULT_PATHS, `${folder}/**`]),
        });
        const r = check(dir, { way });
        expect(r.code).toBe(1);
        lists(r, "oracle", "✗", [`${folder}/common.txt`]);
        const labelled = check(dir, { way, labels: [ORACLE_LABEL] });
        passes(labelled);
        lists(labelled, "oracle", "✓", [`${folder}/common.txt`]);
      }
    },
  );

  it.each(WAYS)("keeps the paths that only the merge base, or only HEAD, protects (%s)", (way) => {
    const all = ["a", "b", "c"].map((f) => `spec/${f}/**`);
    const data = Object.fromEntries(["a", "b", "c", "d"].map((f) => [`spec/${f}/x.txt`, "1\n"]));
    const dir = repo({ base: data, config: workflow(600, [all[0] ?? ""]) });
    commit(dir, "feat(S-041): all", {
      ...Object.fromEntries(Object.keys(data).map((p) => [p, "2\n"])),
      [CONFIG]: workflow(600, [all[2] ?? ""]),
    });
    on(dir, "main");
    commit(dir, "chore: other paths", { [CONFIG]: workflow(600, [all[1] ?? ""]) });
    lists(check(dir, { way }), "oracle", "✗", ["spec/a/x.txt", "spec/b/x.txt", "spec/c/x.txt"]);
  });

  it.each(WAYS)(
    "takes the smallest limit of the three, and says which of them set it (%s)",
    (way) => {
      // Merge base, base.sha, HEAD; the smallest is 7 in each row.
      const rows: [number, number, number, string[]][] = [
        [600, 7, 600, [way]],
        [7, 600, 600, ["merge base"]],
        [600, 500, 7, ["HEAD"]],
        [9, 7, 8, [way]],
        [600, 7, 7, ["HEAD", way]],
      ];
      for (const [atMergeBase, atBase, atHead, from] of rows) {
        const dir = repo({ config: workflow(atMergeBase) });
        commit(dir, "feat(S-041): code", { [CONFIG]: workflow(atHead), "src/a.ts": code(7) });
        on(dir, "main");
        commit(dir, "chore: limit", { [CONFIG]: workflow(atBase), "docs/notes.md": "more\n" });
        const fits = check(dir, { way });
        expect(fits.gates.get("size")?.mark, fits.out).toBe("✓");
        expect(limitOf(fits)).toEqual({ limit: 7, from: [...from].sort() });
        on(dir, "topic");
        commit(dir, "feat(S-041): one more", { "src/b.ts": code(1) });
        const over = check(dir, { way });
        expect(over.code).toBe(1);
        expect(over.gates.get("size")?.mark).toBe("✗");
        expect(over.gates.get("size")?.head).toContain("8 changed lines");
        expect(limitOf(over)).toEqual({ limit: 7, from: [...from].sort() });
      }
    },
  );

  it("reads base.sha, not a local branch, in a clone with no origin", () => {
    const dir = repo();
    commit(dir, "feat(S-041): code", { "src/a.ts": code(9) });
    on(dir, "main");
    const named = commit(dir, "chore: limit", { [CONFIG]: workflow(50) });
    commit(dir, "chore: a smaller limit", { [CONFIG]: workflow(5) });
    const r = check(dir, { baseSha: named });
    passes(r);
    expect(limitOf(r)).toEqual({ limit: 50, from: ["base.sha"] });
    expect(check(dir).code).toBe(1);
  });

  it.each(WAYS)(
    "fails closed on a workflow.yaml there that is not valid, whatever the labels (%s)",
    (way) => {
      const bad: [string, Files][] = [
        ["a list that is empty", { [CONFIG]: workflow(600, []) }],
        ["a limit that is no number", { [CONFIG]: workflow('"600"') }],
        ["a limit of zero", { [CONFIG]: workflow(0) }],
        ["text that does not parse", { [CONFIG]: "oracle: [\n" }],
        ["a path that is no folder", { [CONFIG]: workflow(600, ["tests/acceptance/*.ts"]) }],
        ["a link", { [CONFIG]: { link: "../docs/notes.md" } }],
      ];
      for (const [what, files] of bad) {
        const dir = repo();
        commit(dir, "feat(S-041): code", { "src/a.ts": code(1) });
        on(dir, "main");
        commit(dir, "chore: config", files);
        const r = check(dir, { way, labels: [ORACLE_LABEL, RECORD_LABEL, "no-story"] });
        expect(r.code, what).toBe(1);
        expect(r.gates.get("oracle")?.mark, what).toBe("✗");
        if (what === "a path that is no folder") continue; // A limit is still there to read.
        expect(r.gates.get("size")?.mark, what).toBe("✗");
        expect(r.gates.get("oracle")?.text, what).toContain(way);
      }
    },
  );

  it.each(WAYS)(
    "leaves out a commit without the file, as for a project that adopts Sprintloop (%s)",
    (way) => {
      const adopted = repo({ config: null });
      commit(adopted, "feat(S-041): code", { [CONFIG]: workflow(90), "src/a.ts": code(9) });
      on(adopted, "main");
      commit(adopted, "chore: adopt", { [CONFIG]: workflow(8) });
      const r = check(adopted, { way });
      expect(r.code).toBe(1);
      expect(limitOf(r)).toEqual({ limit: 8, from: [way] });

      const dropped = repo({ config: workflow(8) });
      commit(dropped, "feat(S-041): code", { "src/a.ts": code(9) });
      on(dropped, "main");
      commit(dropped, "chore: drop", { [CONFIG]: null });
      expect(limitOf(check(dropped, { way }))).toEqual({ limit: 8, from: ["HEAD", "merge base"] });
    },
  );

  it.each(WAYS)("reads the project's own file when the project is in a folder (%s)", (way) => {
    const dir = repo({ prefix: "app/", base: { "spec/x.txt": "1\n" } });
    commit(dir, "feat(S-041): data", { "app/spec/x.txt": "2\n", "app/src/a.ts": code(4) });
    on(dir, "main");
    commit(dir, "chore: rules", { [`app/${CONFIG}`]: workflow(3, ["spec/**"]) });
    const r = check(dir, { way, prefix: "app/" });
    lists(r, "oracle", "✗", ["spec/x.txt"]);
    // The data file of "spec/" is code: one line out and one in, next to the four.
    expect(r.gates.get("size")?.head).toContain("6 changed lines");
    expect(limitOf(r)).toEqual({ limit: 3, from: [way] });
  });
});

// ---------------------------------------------------------------------------------------------
const BRANCHED = /locked on the base branch after the pull request branched/;
const LOCK_43: Files = {
  ".sprint/stories/S-043.md": story("S-043"),
  "tests/acceptance/S-043.first.test.ts": CASE,
  "tests/fixtures/locked/S-043/one/in.txt": "in\n",
};

describe("S-068 AC2: stories locked on the base branch after the pull request branched", () => {
  it.each(WAYS)(
    "names each file that the pull request adds to such a story, and no other (%s)",
    (way) => {
      const dir = repo();
      commit(dir, "test(S-041): lock", { "tests/acceptance/S-041.own.test.ts": CASE });
      commit(dir, STRENGTHEN("S-042"), { "tests/acceptance/S-042.alpha-strict.test.ts": CASE });
      passes(check(dir, { way }));
      const added = [
        "tests/acceptance/S-043.more.test.ts",
        "tests/fixtures/locked/S-043/two/in.txt",
      ];
      commit(dir, "test: add", { [added[0] ?? ""]: CASE, [added[1] ?? ""]: "in\n" });
      // Not locked anywhere else yet: today's rule takes them as the story's own.
      passes(check(dir, { way }));
      mergeIntoMain(dir, "test(S-043): lock", LOCK_43);
      const r = check(dir, { way });
      expect(r.code).toBe(1);
      lists(r, "oracle", "✗", added);
      for (const line of r.gates.get("oracle")?.text.split("\n").slice(1) ?? []) {
        expect(line).toMatch(BRANCHED);
        expect(line).toContain("S-043");
        expect(line).toMatch(/merge the base branch/);
      }
      const labelled = check(dir, { way, labels: [ORACLE_LABEL] });
      passes(labelled);
      lists(labelled, "oracle", "✓", added);
      expect(check(dir, { way, labels: [RECORD_LABEL, "no-story"] }).code).toBe(1);
    },
  );

  it("counts a strengthen commit, the same bytes as the base's, and a file added and removed", () => {
    const first = "tests/acceptance/S-043.first.test.ts";
    const strict = "tests/acceptance/S-043.first-strict.test.ts";
    const cases: [string, (dir: string) => void][] = [
      [strict, (dir) => commit(dir, STRENGTHEN("S-043"), { [strict]: CASE })],
      [first, (dir) => commit(dir, "test(S-043): lock", { [first]: CASE })],
      [
        first,
        (dir) => {
          commit(dir, "test(S-043): lock", { [first]: CASE });
          commit(dir, "test(S-043): drop", { [first]: null });
        },
      ],
    ];
    for (const [path, change] of cases) {
      const dir = repo();
      change(dir);
      mergeIntoMain(dir, "test(S-043): lock", LOCK_43);
      const r = check(dir);
      expect(r.code).toBe(1);
      lists(r, "oracle", "✗", [path]);
      expect(r.gates.get("oracle")?.text).toMatch(BRANCHED);
    }
  });

  it("looks at the history of base.sha: the story's files need not be there any more", () => {
    const drop: Files = {
      "tests/acceptance/S-043.first.test.ts": null,
      "tests/fixtures/locked/S-043": null,
    };
    for (const beforeTheMerge of [false, true]) {
      const dir = repo();
      commit(dir, "test: add", { "tests/acceptance/S-043.more.test.ts": CASE });
      if (beforeTheMerge) {
        on(dir, "main");
        git(dir, "checkout", "-q", "-b", "both");
        commit(dir, "test(S-043): lock", LOCK_43);
        commit(dir, "chore: drop them", drop);
        on(dir, "main");
        git(dir, "merge", "-q", "--no-ff", "-m", "Merge both", "both");
      } else {
        mergeIntoMain(dir, "test(S-043): lock", LOCK_43);
        commit(dir, "chore: drop them", drop);
      }
      const r = check(dir);
      lists(r, "oracle", "✗", ["tests/acceptance/S-043.more.test.ts"]);
      expect(r.gates.get("oracle")?.text).toMatch(BRANCHED);
    }
  });

  it("knows a story by its files in any one of the protected folders", () => {
    for (const path of ["tests/acceptance/S-043.a.test.ts", "tests/fixtures/locked/S-043/in.txt"]) {
      for (const mine of [
        "tests/acceptance/S-043.b.test.ts",
        "tests/fixtures/locked/S-043/b.txt",
      ]) {
        const dir = repo();
        commit(dir, "test: add", { [mine]: "b\n" });
        mergeIntoMain(dir, "test(S-043): lock", { [path]: "a\n" });
        const r = check(dir);
        lists(r, "oracle", "✗", [mine]);
        expect(r.gates.get("oracle")?.text).toMatch(BRANCHED);
      }
    }
  });

  it.each(WAYS)(
    "applies the usual rules once the branch has merged the commit that locked the story (%s)",
    (way) => {
      const strict = "tests/acceptance/S-043.first-strict.test.ts";
      const plain = "tests/acceptance/S-043.more.test.ts";
      for (const newer of [false, true]) {
        const dir = repo();
        mergeIntoMain(dir, "test(S-043): lock", LOCK_43);
        on(dir, "topic");
        git(dir, "merge", "-q", "--no-ff", "-m", "Merge main", "main");
        commit(dir, STRENGTHEN("S-043"), { [strict]: CASE });
        if (newer) {
          on(dir, "main");
          commit(dir, "docs: later", { "docs/notes.md": "later\n" });
        }
        passes(check(dir, { way }));
        commit(dir, "test(S-043): more", { [plain]: CASE });
        const r = check(dir, { way });
        expect(r.code).toBe(1);
        lists(r, "oracle", "✗", [plain]);
        expect(r.gates.get("oracle")?.text).not.toMatch(BRANCHED);
      }
    },
  );

  it.each(WAYS)("finds the lock in HEAD when each branch has merged the other (%s)", (way) => {
    // Two merge bases, of which git names one first by their dates: try both orders.
    for (const [mine, theirs] of [
      ["2026-01-02T00:00:00Z", "2026-01-01T00:00:00Z"],
      ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"],
    ] as const) {
      const dir = repo();
      const dated = (date: string, run: () => string) => {
        ENV.GIT_COMMITTER_DATE = date;
        try {
          return run();
        } finally {
          delete ENV.GIT_COMMITTER_DATE;
        }
      };
      const x = dated(mine, () => commit(dir, "docs: mine", { "docs/mine.md": "a\n" }));
      const y = dated(theirs, () => mergeIntoMain(dir, "test(S-043): lock", LOCK_43));
      git(dir, "merge", "-q", "--no-ff", "-m", "Merge topic", x);
      on(dir, "topic");
      git(dir, "merge", "-q", "--no-ff", "-m", "Merge main", y);
      expect(git(dir, "merge-base", "--all", "main", "HEAD").split("\n").sort()).toEqual(
        [x, y].sort(),
      );
      commit(dir, STRENGTHEN("S-043"), { "tests/acceptance/S-043.first-strict.test.ts": CASE });
      const r = check(dir, { way });
      passes(r);
      expect(r.out).not.toMatch(BRANCHED);
    }
  });

  it("applies the usual rules on a late run, once the base branch has merged the head", () => {
    const dir = repo();
    const start = git(dir, "rev-parse", "main");
    commit(dir, "test(S-041): lock", { "tests/acceptance/S-041.own.test.ts": CASE });
    on(dir, "main");
    git(dir, "merge", "-q", "--no-ff", "-m", "Merge topic", "topic");
    git(dir, "update-ref", "refs/remotes/origin/main", "main");
    passes(check(dir, { baseSha: start }));
  });

  it("applies the usual rules to a story locked before the branch, whatever the base adds", () => {
    const dir = repo();
    commit(dir, STRENGTHEN("S-042"), { "tests/acceptance/S-042.alpha-strict.test.ts": CASE });
    on(dir, "main");
    commit(dir, STRENGTHEN("S-042"), { "tests/acceptance/S-042.beta-strict.test.ts": CASE });
    passes(check(dir));
  });

  it.each(WAYS)("does not take one story for another whose id starts alike (%s)", (way) => {
    for (const [locked, mine] of [
      ["S-0431", "S-043"],
      ["S-043", "S-0431"],
    ]) {
      const dir = repo();
      commit(dir, `test(${mine}): lock`, { [`tests/acceptance/${mine}.a.test.ts`]: CASE });
      mergeIntoMain(dir, `test(${locked}): lock`, {
        [`tests/acceptance/${locked}.a.test.ts`]: CASE,
        [`tests/fixtures/locked/${locked}/in.txt`]: "in\n",
      });
      passes(check(dir, { way }));
    }
  });

  it("reads base.sha, not a local branch, in a clone with no origin", () => {
    const dir = repo();
    commit(dir, "test(S-043): add", { "tests/acceptance/S-043.more.test.ts": CASE });
    on(dir, "main");
    const named = commit(dir, "docs: later", { "docs/notes.md": "later\n" });
    mergeIntoMain(dir, "test(S-043): lock", LOCK_43);
    passes(check(dir, { baseSha: named }));
    expect(check(dir).code).toBe(1);
  });

  it.each(WAYS)(
    "covers a folder that only the base branch protects, and a project in a folder (%s)",
    (way) => {
      const dir = repo({ prefix: "app/" });
      commit(dir, "feat(S-041): data", { "app/spec/S-043.more.txt": "1\n" });
      on(dir, "main");
      commit(dir, "test(S-043): lock", {
        [`app/${CONFIG}`]: workflow(600, [...DEFAULT_PATHS, "spec/**"]),
        "app/spec/S-043/in.txt": "in\n",
      });
      const r = check(dir, { way, prefix: "app/" });
      lists(r, "oracle", "✗", ["spec/S-043.more.txt"]);
      expect(r.gates.get("oracle")?.text).toMatch(BRANCHED);
    },
  );
});

// ---------------------------------------------------------------------------------------------
describe("S-068 AC1, AC2: which commit is the base branch's current one", () => {
  /** A pull request of 9 lines that also adds a file to S-043; main's tip refuses both. */
  const behind = () => {
    const dir = repo();
    const start = git(dir, "rev-parse", "main");
    commit(dir, "feat(S-041): code", {
      "src/a.ts": code(9),
      "tests/acceptance/S-043.more.test.ts": CASE,
    });
    mergeIntoMain(dir, "test(S-043): lock", { ...LOCK_43, [CONFIG]: workflow(5) });
    return { dir, start };
  };
  const both = (r: Result) => {
    expect(r.code).toBe(1);
    expect(limitOf(r)).toEqual({ limit: 5, from: ["base branch"] });
    lists(r, "oracle", "✗", ["tests/acceptance/S-043.more.test.ts"]);
    expect(r.gates.get("oracle")?.text).toMatch(BRANCHED);
  };

  it("is the one that the ref of the event's branch names, whatever the name", () => {
    for (const name of ["main", "release/2.x", "-main", "main.v1", "é"]) {
      const { dir, start } = behind();
      const event = { baseSha: start, baseRef: name };
      git(dir, "update-ref", `refs/remotes/origin/${name}`, start);
      git(dir, "update-ref", "refs/remotes/origin/other", "main");
      passes(check(dir, event));
      git(dir, "update-ref", `refs/remotes/origin/${name}`, "main");
      both(check(dir, event));
    }
  });

  it("is base.sha, and nothing is printed about it, without such a ref or a branch name", () => {
    const { dir, start } = behind();
    const plain = check(dir, { baseSha: start });
    passes(plain);
    // Refs that are near the name: a tag, another remote, and a branch below a folder.
    git(dir, "tag", "origin/main", "main");
    git(dir, "update-ref", "refs/remotes/upstream/main", "main");
    git(dir, "update-ref", "refs/remotes/origin/main/next", "main");
    for (const baseRef of ["main", "absent", "", null, 7]) {
      const r = check(dir, { baseSha: start, baseRef });
      expect([r.code, r.out, r.err]).toEqual([0, plain.out, ""]);
    }
  });

  it("is read through a tag object and through a symbolic ref", () => {
    const { dir, start } = behind();
    git(dir, "tag", "-a", "-m", "tag", "v1", "main");
    git(dir, "update-ref", "refs/remotes/origin/tagged", "refs/tags/v1");
    git(dir, "symbolic-ref", "refs/remotes/origin/linked", "refs/heads/main");
    for (const baseRef of ["tagged", "linked"]) both(check(dir, { baseSha: start, baseRef }));
  });

  it("fails closed on a ref that names no commit, whatever the labels", () => {
    const { dir, start } = behind();
    const refs = join(dir, ".git/refs/remotes/origin");
    mkdirSync(refs, { recursive: true });
    writeFileSync(join(refs, "missing"), `${"12".repeat(20)}\n`);
    writeFileSync(join(refs, "garbled"), "no id\n");
    writeFileSync(join(refs, "empty"), "");
    git(dir, "update-ref", "refs/remotes/origin/tree", git(dir, "rev-parse", "HEAD^{tree}"));
    git(dir, "symbolic-ref", "refs/remotes/origin/dangling", "refs/heads/none");
    for (const baseRef of ["missing", "garbled", "empty", "tree", "dangling"]) {
      const labels = [ORACLE_LABEL, RECORD_LABEL, "no-story"];
      const r = check(dir, { baseSha: start, baseRef, labels });
      expect(r.code, baseRef).toBe(1);
      expect(r.gates.get("oracle")?.mark, baseRef).toBe("✗");
      expect(r.gates.get("size")?.mark, baseRef).toBe("✗");
      expect(r.gates.get("oracle")?.text).toContain(`refs/remotes/origin/${baseRef}`);
    }
  });

  it("counts next to base.sha when the base branch was rewritten and lacks it", () => {
    for (const strict of ["base.sha", "base branch"]) {
      const { dir, start } = behind();
      git(dir, "branch", "-q", "old", "main");
      git(dir, "checkout", "-q", "-B", "main", start);
      commit(dir, "docs: rewritten", { "docs/notes.md": "again\n" });
      const [sha, tip] = strict === "base.sha" ? ["old", "main"] : ["main", "old"];
      git(dir, "update-ref", "refs/remotes/origin/main", tip as string);
      const r = check(dir, { baseSha: git(dir, "rev-parse", sha as string) });
      expect(r.code).toBe(1);
      expect(limitOf(r)).toEqual({ limit: 5, from: [strict] });
      lists(r, "oracle", "✗", ["tests/acceptance/S-043.more.test.ts"]);
      expect(r.gates.get("oracle")?.text).toMatch(BRANCHED);
    }
  });

  it("counts, and is named, when the branch merged it and then raised its limit", () => {
    const dir = repo();
    const start = git(dir, "rev-parse", "main");
    on(dir, "main");
    commit(dir, "chore: limit", { [CONFIG]: workflow(5) });
    on(dir, "topic");
    git(dir, "merge", "-q", "--no-ff", "-m", "Merge main", "main");
    commit(dir, "feat(S-041): code", { [CONFIG]: workflow(600), "src/a.ts": code(9) });
    const r = check(dir, { way: "base branch", baseSha: start });
    expect(r.gates.get("size")?.mark).toBe("✗");
    expect(limitOf(r)).toEqual({ limit: 5, from: ["base branch"] });
  });

  it("counts together with base.sha when each has a rule of its own", () => {
    const dir = repo({ base: { "spec/a/x.txt": "1\n", "spec/b/x.txt": "1\n" } });
    commit(dir, "feat(S-041): data", { "spec/a/x.txt": "2\n", "spec/b/x.txt": "2\n" });
    on(dir, "main");
    const named = commit(dir, "chore: a", { [CONFIG]: workflow(50, ["spec/a/**"]) });
    commit(dir, "chore: b", { [CONFIG]: workflow(50, ["spec/b/**"]) });
    const r = check(dir, { way: "base branch", baseSha: named });
    lists(r, "oracle", "✗", ["spec/a/x.txt", "spec/b/x.txt"]);
    expect(limitOf(r)).toEqual({ limit: 50, from: ["base branch", "base.sha"] });
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-068 AC3: a change to the exception records needs its own label", () => {
  const other = ".sprint/exceptions/X-002.md";
  const cases: [string, (dir: string) => void, string[]][] = [
    ["an addition", (d) => commit(d, "docs: add", { [other]: "two\n" }), [other]],
    ["a change", (d) => commit(d, "docs: edit", { [RECORD]: "record two\n" }), [RECORD]],
    ["a deletion", (d) => commit(d, "docs: drop", { [RECORD]: null }), [RECORD]],
    [
      "a rename",
      (d) => {
        git(d, "mv", RECORD, other);
        commit(d, "docs: rename", {});
      },
      [RECORD, other],
    ],
    [
      "a rename out of the folder",
      (d) => {
        git(d, "mv", RECORD, "docs/X-001.md");
        commit(d, "docs: move", {});
      },
      [RECORD],
    ],
    [
      "a rename into the folder",
      (d) => {
        git(d, "mv", "docs/notes.md", other);
        commit(d, "docs: move", {});
      },
      [other],
    ],
    ["a link", (d) => commit(d, "docs: link", { [other]: { link: "X-001.md" } }), [other]],
    [
      "a mode",
      (d) => {
        git(d, "update-index", "--chmod=+x", RECORD);
        git(d, "commit", "-q", "-m", "chore: mode");
        git(d, "checkout", "-q", "-f", "topic");
      },
      [RECORD],
    ],
    [
      "a gitlink that .gitmodules says to ignore",
      (d) => {
        const path = ".sprint/exceptions/mod";
        const id = git(d, "rev-parse", "HEAD");
        const modules = `[submodule "m"]\n\tpath = ${path}\n\turl = ./m\n\tignore = all\n`;
        commit(d, "chore: modules", { ".gitmodules": modules });
        git(d, "update-index", "--add", "--cacheinfo", `160000,${id},${path}`);
        git(d, "commit", "-q", "-m", "chore: module");
      },
      [".sprint/exceptions/mod"],
    ],
    [
      "a link in place of the folder",
      (d) => commit(d, "chore: link", { ".sprint/exceptions": { link: "../docs" } }),
      [".sprint/exceptions", RECORD],
    ],
    [
      "files of any name and depth",
      (d) =>
        commit(d, "docs: names", {
          ".sprint/exceptions/README.txt": "a\n",
          ".sprint/exceptions/old/deep/X-009.md": "a\n",
          ".sprint/exceptions/a\nb é.md": "a\n",
        }),
      [
        ".sprint/exceptions/README.txt",
        ".sprint/exceptions/old/deep/X-009.md",
        ".sprint/exceptions/a\nb é.md",
      ],
    ],
  ];
  for (const [what, change, paths] of cases) {
    it(`lists ${what}, and passes only with the label`, () => {
      const dir = repo();
      change(dir);
      const labels = [ORACLE_LABEL, "judge-change-approved", "no-story", "Exception-Approved"];
      const r = check(dir, { labels });
      expect(r.code).toBe(1);
      lists(r, "exceptions", "✗", paths);
      expect(r.gates.get("exceptions")?.head).toContain(RECORD_LABEL);
      const labelled = check(dir, { labels: [RECORD_LABEL] });
      passes(labelled);
      lists(labelled, "exceptions", "✓", paths);
    });
  }

  it("tells two names that are not UTF-8 apart", () => {
    const dir = repo();
    const folder = Buffer.from(join(dir, ".sprint/exceptions/n"));
    for (const byte of [0xfe, 0xff]) {
      writeFileSync(Buffer.concat([folder, Buffer.from([byte])]), "a\n");
    }
    commit(dir, "docs: bytes", {});
    const r = check(dir);
    expect(r.code).toBe(1);
    expect(r.gates.get("exceptions")?.mark).toBe("✗");
    expect(new Set(r.gates.get("exceptions")?.paths).size).toBe(2);
  });

  it("prints nothing when no record changed", () => {
    const dir = repo();
    commit(dir, "docs: near the folder", {
      ".sprint/exceptions.md": "a\n",
      ".sprint/exceptions-old/X-001.md": "a\n",
      ".sprint/stories/exceptions/X-001.md": "a\n",
      "docs/.sprint/exceptions/X-001.md": "a\n",
    });
    // A record that main changes later is not the pull request's change.
    on(dir, "main");
    commit(dir, "docs: records on main", { [RECORD]: "main\n", [other]: "main\n" });
    const r = check(dir, { labels: [RECORD_LABEL] });
    passes(r);
    expect([...r.gates.keys()]).toEqual(["oracle", "size", "story", "workflow"]);
  });

  it("does not let the label stand for another", () => {
    const dir = repo();
    commit(dir, "docs: both", {
      [RECORD]: "two\n",
      "tests/acceptance/S-042.alpha.test.ts": "it('other', () => {});\n",
    });
    const r = check(dir, { labels: [RECORD_LABEL] });
    expect(r.code).toBe(1);
    lists(r, "exceptions", "✓", [RECORD]);
    lists(r, "oracle", "✗", ["tests/acceptance/S-042.alpha.test.ts"]);
    expect(check(dir, { labels: [ORACLE_LABEL] }).code).toBe(1);
    passes(check(dir, { labels: [ORACLE_LABEL, RECORD_LABEL] }));
  });

  it("covers the records of a project in a folder", () => {
    const dir = repo({ prefix: "app/" });
    commit(dir, "docs: edit", { [`app/${RECORD}`]: "two\n" });
    const r = check(dir, { prefix: "app/" });
    expect(r.code).toBe(1);
    lists(r, "exceptions", "✗", [`app/${RECORD}`]);
    passes(check(dir, { prefix: "app/", labels: [RECORD_LABEL] }));
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-068 AC4: what the documents say", () => {
  const section = readFileSync(".sprint/README.md", "utf8")
    .split(/^## /m)
    .find((s) => s.startsWith("Approved exceptions"));
  const documents = {
    readme: section ?? "",
    model: readFileSync("docs/security/threat-model.md", "utf8"),
  };
  for (const [name, text] of Object.entries(documents)) {
    /** The lines (one paragraph or list item each) that hold every pattern. */
    const saying = (...patterns: RegExp[]) =>
      text.split("\n").filter((line) => patterns.every((p) => p.test(line)));
    it(`${name}: the label, and that who set it is not checked`, () => {
      const who = /(not|never) (check|know|say|verify)[^.]* who/;
      expect(saying(/`spl check pr`/, /`exception-approved`/, who, /#58/)).not.toEqual([]);
    });
    it(`${name}: the commits whose rules count together, and which one is the current one`, () => {
      const together = [/merge base/, /`base\.sha`/, /base branch's current commit/, /HEAD/];
      expect(saying(...together, /together/)).not.toEqual([]);
      expect(saying(/`refs\/remotes\/origin\/<base\.ref>`/, /`base\.sha` stands/)).not.toEqual([]);
    });
    it(`${name}: a run is not repeated when the base branch moves`, () => {
      expect(saying(/current commit/, /not judged again/, /when the checks ran/)).not.toEqual([]);
    });
    it(`${name}: a dropped locked test file fails, whatever the labels`, () => {
      const drops = /(drop|delet)/;
      expect(saying(/`spl check tests`/, drops, /label/, /exception/)).not.toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------------------------
describe("S-068 AC5: a pull request up to date with the base branch gets today's output", () => {
  it("prints the same lines when base.sha is older than what the branch has merged", () => {
    const dir = repo();
    const start = git(dir, "rev-parse", "main");
    mergeIntoMain(dir, "test(S-043): lock", { ...LOCK_43, [RECORD]: "record two\n" });
    on(dir, "topic");
    git(dir, "merge", "-q", "--no-ff", "-m", "Merge main", "main");
    commit(dir, "feat(S-041): code", { "src/a.ts": code(5) });
    commit(dir, STRENGTHEN("S-043"), { "tests/acceptance/S-043.first-strict.test.ts": CASE });
    const plain = check(dir, { baseSha: start, baseRef: null });
    const r = check(dir, { way: "base branch", baseSha: start });
    passes(r);
    // Without the branch's name the record that main changed counts as the pull request's.
    lists(plain, "exceptions", "✗", [RECORD]);
    const upToWorkflow = (text: string) => text.split("\n").slice(0, 5);
    expect(upToWorkflow(r.out)).toEqual(upToWorkflow(plain.out));
    expect(r.gates.get("size")?.head).not.toContain("set by");
    expect([...r.gates.keys()]).toEqual(["oracle", "size", "story", "workflow"]);
    // A record that the pull request changes on top of main's is still listed.
    commit(dir, "docs: record", { [RECORD]: "record three\n" });
    lists(check(dir, { way: "base branch", baseSha: start }), "exceptions", "✗", [RECORD]);
  });

  it.each(WAYS)("prints the same lines, whatever sets the limit (%s)", (way) => {
    for (const [atBase, atHead] of [
      [600, 600],
      [600, 20],
      [20, 600],
    ] as const) {
      const dir = repo();
      on(dir, "main");
      commit(dir, "chore: limit", { [CONFIG]: workflow(atBase) });
      mergeIntoMain(dir, "test(S-043): lock", LOCK_43);
      on(dir, "topic");
      git(dir, "merge", "-q", "--no-ff", "-m", "Merge main", "main");
      commit(dir, "feat(S-041): code", { "src/a.ts": code(5) });
      const labels = atBase === atHead ? [] : ["judge-change-approved"];
      if (atBase !== atHead) commit(dir, "chore: limit", { [CONFIG]: workflow(atHead) });
      const excluded = atBase === atHead ? 0 : 2;
      const r = check(dir, { way, labels });
      passes(r);
      expect(r.out.split("\n").slice(0, 5)).toEqual([
        "✓ oracle: no locked file changed",
        `✓ size: 5 changed lines of code (limit ${Math.min(atBase, atHead)}: limits.max_pr_changed_lines, the smaller of the merge base and HEAD)`,
        `    ${excluded} changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)`,
        "✓ story: references S-041",
        "✓ workflow: no change to .github/workflows/ or action/",
      ]);
      expect(r.gates.has("exceptions")).toBe(false);
    }
  });
});
