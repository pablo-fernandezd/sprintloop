// S-090: `spl check pr` judges a pull request by each way in which git can merge it into the base
// branch's current commit: git's default merge and, for each merge base, the merge from that base
// alone in which git looks for no renames. The size gate counts the largest result (AC1), the other
// gates list what they list for one of the results (AC2), and a line `merge` tells of a merge that
// was not made (AC3). With one result the output stays as it was (AC4).
// Locked oracle: do not edit after the spec commit.
//
// Each test builds a git repository offline: `main`, and `topic`, the pull request's branch. `main`
// is the clone's `refs/remotes/origin/main`, and `base.sha` a merge base, as in CI. In a crossed
// history `main` and `topic` have each merged commits of the other, so there are several merge
// bases. Which one git names first depends on the dates, and which one has the lowest id on the
// messages: the tests choose both. No test skips: before git 2.50 a merge still follows a renamed
// file, and the test on renamed files expects that of such a git.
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s090-")));
  dirs.push(dir);
  return dir;
}
/** Runs git at `minute`: the dates decide which of several merge bases git names first. */
function at(dir: string, minute: number, ...args: string[]): string {
  const date = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
  const env = { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}
const git = (dir: string, ...args: string[]) => at(dir, 59, ...args);
const on = (dir: string, branch: string) => git(dir, "checkout", "-q", branch);
const merge = (dir: string, minute: number, rev: string) =>
  at(dir, minute, "merge", "-q", "--no-ff", "-m", "Merge", rev);
/** Whether this git looks for no renames when `merge.renames` is off, as git does from 2.50 on. */
function leavesRenamesOut(): boolean {
  const [, major, minor] = /(\d+)\.(\d+)/.exec(git(tmpdir(), "version")) ?? [];
  return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 50);
}

/** Files by path: text, or null for no such file. */
type Files = Record<string, string | null>;
function write(dir: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    rmSync(full, { recursive: true, force: true });
    if (text === null) continue;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}
function commit(dir: string, minute: number, files: Files, subject = "feat(S-041): files"): string {
  write(dir, files);
  at(dir, minute, "add", "-A");
  at(dir, minute, "commit", "-q", "--allow-empty", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}
/** HEAD with another message, so that its id sorts before (or after) `other`. */
function withId(dir: string, minute: number, before: boolean, other: string): string {
  const [tree, parent] = [git(dir, "rev-parse", "HEAD^{tree}"), git(dir, "rev-parse", "HEAD^")];
  for (let i = 0; ; i++) {
    const id = at(dir, minute, "commit-tree", "-p", parent, "-m", `chore: ${i}`, tree);
    if (id < other !== before) continue;
    git(dir, "reset", "-q", "--hard", id);
    return id;
  }
}

/** 40 lines that name the file, with some of them replaced. */
const text = (path: string, edits: Record<number, string> = {}) =>
  Array.from({ length: 40 }, (_, i) => `${edits[i] ?? `// ${path} ${i}`}\n`).join("");
/** The files with the lines from `line` on replaced, `count` of them. */
const edited = (paths: string[], line: number, by: string, count = 1): Files =>
  Object.fromEntries(
    paths.map((p) => {
      const lines = Array.from({ length: count }, (_, i) => [line + i, `${by} ${i}`]);
      return [p, text(p, Object.fromEntries(lines))];
    }),
  );
const plain = (paths: string[]): Files => Object.fromEntries(paths.map((p) => [p, text(p)]));

const WORKFLOW = ".sprint/workflow.yaml";
/** Keys far enough from each other that two branches can change one each. */
const workflow = ({ limit = 600, one = 1, two = 1 } = {}) =>
  `version: 1\noracle:\n  protected_paths: ["tests/acceptance/**"]\n#\n#\n#\nlimits:\n  max_pr_changed_lines: ${limit}\n#\n#\n#\ngates:\n  one: ${one}\n  #\n  #\n  #\n  two: ${two}\n`;
const CONFIG = "vitest.config.ts";
const SETUP = "tests/setup.ts";
const PROJECT: Files = {
  [WORKFLOW]: workflow(),
  ".sprint/stories/S-041.md": '---\nid: S-041\ntitle: "Fixture"\n---\n',
  [CONFIG]: `export default {\n  test: {\n    setupFiles: ["./${SETUP}"],\n  },\n};\n`,
  [SETUP]: text(SETUP),
};
/** `main` with a project and these files; `topic` is made there and checked out. */
function repo(files: Files = {}): string {
  const dir = temp();
  at(dir, 0, "init", "-q", "-b", "main");
  commit(dir, 1, { ...PROJECT, ...files }, "chore: base");
  at(dir, 1, "checkout", "-q", "-b", "topic");
  return dir;
}

/** Which merge base git names first, and which one has the lowest id. */
interface Order {
  first: "mine" | "theirs";
  lowest: "mine" | "theirs";
}
const ORDERS: Order[] = [
  { first: "mine", lowest: "mine" },
  { first: "mine", lowest: "theirs" },
  { first: "theirs", lowest: "mine" },
  { first: "theirs", lowest: "theirs" },
];
const named = (order: Order) => `${order.first} first, ${order.lowest} lowest`;
/**
 * `topic` has merged `theirs`, a commit of `main`, and `main` has merged `mine`, one of `topic`.
 * `topic` is checked out.
 */
function crossed(dir: string, mine: Files, theirs: Files, order: Order) {
  const ours = commit(dir, order.first === "mine" ? 15 : 5, mine);
  on(dir, "main");
  commit(dir, 10, theirs, "chore: main");
  const other = withId(dir, 10, order.lowest === "theirs", ours);
  merge(dir, 20, ours);
  on(dir, "topic");
  merge(dir, 21, other);
  const bases = git(dir, "merge-base", "--all", "main", "HEAD").split("\n");
  expect(bases).toEqual(order.first === "mine" ? [ours, other] : [other, ours]);
  expect(ours < other).toBe(order.lowest === "mine");
  return { mine: ours, theirs: other };
}
/** `main` goes on with these files, at a later minute; `topic` is checked out again. */
function later(dir: string, files: Files, minute = 40): void {
  on(dir, "main");
  commit(dir, minute, { "docs/later.md": "later\n", ...files }, "chore: later");
  on(dir, "topic");
}

/** Runs the check on HEAD. */
function check(dir: string, options: { baseSha?: string; labels?: string[] } = {}) {
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: (options.labels ?? []).map((name) => ({ name })),
    base: { ref: "main", sha: options.baseSha ?? git(dir, "merge-base", "main", "HEAD") },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
  };
  const event = join(temp(), "event.json");
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const lines = r.stdout.split("\n").filter((line) => line !== "");
  /** The lines of a gate, the first one with its mark; none when it is not printed. */
  const gate = (name: string) => {
    const start = lines.findIndex((line) => line.slice(2).startsWith(`${name}: `));
    if (start < 0) return [];
    const end = lines.findIndex((line, i) => i > start && !line.startsWith("    "));
    return lines.slice(start, end < 0 ? undefined : end);
  };
  /** What the gate lists, sorted: the text in quotes of each listed line, as often as it is there. */
  const listed = (name: string) =>
    gate(name)
      .flatMap((line) => /^ {6}("(?:[^"\\]|\\.)*"(?:: "[^"]*")?)/.exec(line)?.[1] ?? [])
      .sort();
  /** The lines of code that the size gate counts. */
  const code = Number(/^. size: (\d+) changed lines of code/.exec(gate("size")[0] ?? "")?.[1]);
  /** The lines that it does not count. */
  const not = Number(/^ +(\d+) changed lines not counted/.exec(gate("size")[1] ?? "")?.[1]);
  return { status: r.status, out: r.stdout + r.stderr, lines, gate, listed, code, not };
}
const quoted = (...paths: string[]) => paths.map((p) => JSON.stringify(p)).sort();

// ---------------------------------------------------------------------------------------------
// Three sets of files, one or more for each gate. In the crossed history below, git's default merge
// changes on `main` only the files of EVERY; the merge from `mine` alone also those of MINE, and the
// one from `theirs` alone also those of THEIRS.
const MINE = {
  record: ".sprint/exceptions/X-001.md",
  job: ".github/workflows/ci.yml",
  pilot: "bench/container/Dockerfile",
  locked: "tests/acceptance/help-one.ts",
  code: "src/one.ts",
  docs: "docs/one.md",
};
const THEIRS = {
  record: ".sprint/exceptions/X-002.md",
  job: "action/run.sh",
  pilot: "bench/actions/start.sh",
  locked: "tests/acceptance/S-042.two.test.ts",
  code: "src/two.ts",
  docs: "docs/two.md",
};
const EVERY = {
  record: ".sprint/exceptions/X-003.md",
  job: ".github/workflows/three.yml",
  pilot: "bench/actions/three.sh",
  locked: "tests/acceptance/help-three.ts",
  code: "src/three.ts",
  docs: "docs/three.md",
};
/** Changed on `main` alone, and by the same lines on both branches. */
const NONE = {
  record: ".sprint/exceptions/X-004.md",
  job: ".github/workflows/four.yml",
  pilot: "bench/container/four",
  code: "src/four.ts",
};
const SAME = { record: ".sprint/exceptions/X-005.md", job: "action/five.sh", code: "src/five.ts" };
const paths = (set: Record<string, string>) => Object.values(set);

const entry = (name: string, version: string, from = name) => ({
  version,
  resolved: `https://registry.npmjs.org/${from}/-/${from.replace(/^.*\//, "")}-${version}.tgz`,
  integrity: `sha512-${"A".repeat(86)}==`,
});
/** A lockfile with three packages of the test runner; the install refuses vitest's 2.0.0 here. */
const lock = (vitest: string, vite: string, runner: string) => {
  const packages = {
    "node_modules/vitest": entry("vitest", vitest, vitest === "2.0.0" ? "vite" : "vitest"),
    "node_modules/a": entry("a", "1.0.0", "b"),
    "node_modules/vite": entry("vite", vite),
    "node_modules/c": entry("c", "1.0.0"),
    "node_modules/@vitest/runner": entry("@vitest/runner", runner),
  };
  return `${JSON.stringify({ lockfileVersion: 3, packages }, null, 2)}\n`;
};
const LOCK = "package-lock.json";

/** A crossed history that changes the sets above, and the lines that the gate counts for it. */
function sets(order: Order, large: "MINE" | "THEIRS") {
  const start = {
    ...plain([MINE, THEIRS, EVERY, NONE, SAME].flatMap(paths)),
    [WORKFLOW]: workflow(),
    [LOCK]: lock("1.0.0", "1.0.0", "1.0.0"),
    ".nvmrc": "22\n",
  };
  const dir = repo(start);
  // A commit changes the files, the other branch merges it, and `main` takes the change back.
  const [one, two] = large === "MINE" ? [5, 3] : [3, 5];
  const mine = {
    ...edited(paths(THEIRS), 5, "topic", two),
    [SETUP]: text(SETUP, { 5: "topic" }),
    [WORKFLOW]: workflow({ two: 2 }),
    [LOCK]: lock("1.0.0", "2.0.0", "1.0.0"),
  };
  const theirs = {
    ...edited(paths(MINE), 5, "main", one),
    ".nvmrc": "24\n",
    [WORKFLOW]: workflow({ one: 2 }),
    [LOCK]: lock("2.0.0", "1.0.0", "1.0.0"),
  };
  const bases = crossed(dir, mine, theirs, order);
  const back = Object.keys({ ...mine, ...theirs });
  later(dir, {
    ...Object.fromEntries(Object.entries(start).filter(([path]) => back.includes(path))),
    [SETUP]: text(SETUP),
    ...edited(paths(NONE), 20, "main"),
    ...edited(paths(SAME), 20, "both"),
  });
  commit(dir, 41, {
    ...edited(paths(EVERY), 30, "topic"),
    ...edited(paths(SAME), 20, "both"),
    [LOCK]: lock("2.0.0", "2.0.0", "2.0.0"),
  });
  // Three files of code and three others in each set; an edited line is one out and one in. Next to
  // them, one line of `.nvmrc`, of SETUP and of the workflow, and two for each package.
  const set = 6 * 5 + 6 * 1;
  const says = {
    MINE: { code: set + 2, not: set + 2 + 8 },
    THEIRS: { code: set, not: set + 2 + 2 + 8 },
  };
  return { dir, bases, ...says[large] };
}

describe("S-090 AC1, AC2: the gates judge every result", () => {
  for (const [i, order] of ORDERS.entries()) {
    // The largest result is that of the first base and of the last, of the lowest and the highest.
    const large = i % 3 === 0 ? "THEIRS" : "MINE";
    it(
      `lists what each merge changes and counts the largest (${named(order)}, ${large} largest)`,
      () => {
        const { dir, bases, code, not } = sets(order, large);
        // The event can name a merge base, `main`'s commit or an older one: that changes nothing.
        const part = git(dir, "merge-base", bases.mine, bases.theirs);
        const names = [bases.mine, git(dir, "rev-parse", "main"), bases.theirs, part];
        const baseSha = names[i] ?? "";
        const r = check(dir, { baseSha });
        expect(r.gate("merge"), r.out).toEqual([]);
        const all = [MINE, THEIRS, EVERY];
        expect(r.listed("exceptions"), r.out).toEqual(quoted(...all.map((s) => s.record)));
        expect(r.listed("oracle"), r.out).toEqual(quoted(...all.map((s) => s.locked)));
        const keys = ["one", "two"].map((key) => `"${WORKFLOW}": "gates.${key}"`);
        const trusted = quoted(...all.map((s) => s.job), ".nvmrc", SETUP);
        expect(r.listed("trusted"), r.out).toEqual([...trusted, ...keys].sort());
        const packages = ["vitest", "a", "vite", "@vitest/runner"];
        expect(r.listed("workflow"), r.out).toEqual(
          quoted(
            ...all.flatMap((s) => [s.job, s.pilot]),
            ...packages.map((name) => `${LOCK}: node_modules/${name}`),
          ),
        );
        // One line for a package that one merge changes and that the install refuses.
        const reasons = r.gate("workflow").filter((line) => line.includes(LOCK));
        expect(reasons.sort(), r.out).toEqual([
          `      "${LOCK}: node_modules/@vitest/runner" (changed)`,
          `      "${LOCK}: node_modules/a" (another package's tarball)`,
          `      "${LOCK}: node_modules/vite" (changed)`,
          `      "${LOCK}: node_modules/vitest" (changed, another package's tarball)`,
        ]);
        for (const name of ["oracle", "trusted", "exceptions"])
          expect(r.gate(name)[0], r.out).toMatch(/^✗/);
        expect({ code: r.code, not: r.not }, r.out).toEqual({ code, not });
        expect(r.gate("size")[0]).toMatch(/^✓/);
        expect(r.status).toBe(1);
        if (i > 0) return;
        const labels = ["oracle-change-approved", "judge-change-approved", "exception-approved"];
        expect(check(dir, { baseSha, labels }).status).toBe(0);
      },
      SLOW,
    );
  }

  for (const order of ORDERS) {
    it(`judges git's default merge next to that from one merge base (${named(order)})`, () => {
      const side = order.first;
      const start = plain([MINE.job, MINE.code]);
      const dir = repo(start);
      // The merge from `side` alone leaves the workflow file as `main` has it, and the merge from the
      // other commit is a conflict in the other file.
      const files = [edited([MINE.code], 5, "first"), edited([MINE.job], 5, "first")];
      const [mine, theirs] = side === "mine" ? files : files.reverse();
      crossed(dir, mine ?? {}, theirs ?? {}, order);
      later(dir, {});
      commit(dir, 41, { ...edited([MINE.code], 5, "again"), ...plain([MINE.job]) });
      const r = check(dir);
      expect(r.gate("merge"), r.out).toEqual([]);
      expect(r.listed("workflow"), r.out).toEqual(quoted(MINE.job));
      expect(r.code).toBe(4);
    });
  }

  it(
    "judges the merge from each of three merge bases",
    () => {
      const files = [0, 1, 2].map((i) => `.github/workflows/side-${i}.yml`);
      const locked = files.map((_, i) => `tests/acceptance/help-${i}.ts`);
      const dir = repo(plain([...files, ...locked]));
      // Each side changes its own locked file, and the workflow files of the two others: the merge
      // from it changes the two other locked files, and its own workflow file, on `main`. The second
      // workflow file has the most changed lines.
      const lines = [1, 4, 2];
      const change = (i: number) => edited([files[i] ?? ""], 5, "side", lines[i]);
      const sides = files.map((_, i) => {
        git(dir, "checkout", "-q", "-b", `side-${i}`, "main");
        const others = [0, 1, 2].filter((j) => j !== i).map(change);
        return commit(dir, 5 + i, {
          ...Object.assign({}, ...others),
          ...edited([locked[i] ?? ""], 5, "side"),
        });
      });
      for (const [i, branch] of ["main", "topic"].entries()) {
        on(dir, branch);
        for (const [n, side] of sides.entries()) merge(dir, 20 + 5 * i + n, side);
      }
      later(dir, plain([...files, ...locked]));
      expect(git(dir, "merge-base", "--all", "main", "HEAD").split("\n").sort()).toEqual(
        [...sides].sort(),
      );
      const r = check(dir, { baseSha: sides[2] ?? "" });
      expect(r.listed("workflow"), r.out).toEqual(quoted(...files));
      expect(r.listed("oracle"), r.out).toEqual(quoted(...locked));
      expect(r.code).toBe(8);
      expect(r.gate("merge")).toEqual([]);
    },
    SLOW,
  );
});

// ---------------------------------------------------------------------------------------------
describe("S-090 AC1: the size gate", () => {
  /** 400 bytes, or 200, that git calls binary: one line for each 40. */
  const binary = (bytes: number) => `\0${"x".repeat(bytes - 1)}`;

  for (const [large, order] of [
    ["MINE", { first: "mine", lowest: "mine" }],
    ["THEIRS", { first: "mine", lowest: "theirs" }],
  ] as [string, Order][]) {
    it(`prints the largest count with the lines of that result, over the limit (${large})`, () => {
      const dir = repo({ [WORKFLOW]: workflow({ limit: 9 }) });
      const [one, two] = large === "MINE" ? [400, 200] : [200, 400];
      // Each branch adds files that the other merges; `main` removes all of them. The one with more
      // lines of code has fewer lines that do not count.
      const docs = (bytes: number) => "docs\n".repeat(1200 / bytes);
      const mine = { "src/two.bin": binary(two), "docs/two.md": docs(two) };
      const theirs = { "src/one.bin": binary(one), "docs/one.md": docs(one) };
      crossed(dir, mine, theirs, order);
      later(dir, Object.fromEntries(Object.keys({ ...mine, ...theirs }).map((p) => [p, null])));
      const r = check(dir);
      expect(r.gate("size")[0], r.out).toMatch(
        /^✗ size: 10 changed lines of code \(over the limit of 9: /,
      );
      const name = large === "MINE" ? "src/one.bin" : "src/two.bin";
      expect(r.gate("size").slice(1)).toEqual([
        "    3 changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)",
        `      "${name}" (binary, counted as 10 lines)`,
      ]);
      expect(r.gate("merge")).toEqual([]);
      expect(r.status).toBe(1);
    });
  }

  it("fails for a symlink or a gitlink that one of the results adds or changes", () => {
    for (const order of ORDERS.slice(1, 3)) {
      const dir = repo({ "src/a.ts": "a\n" });
      on(dir, "main");
      symlinkSync("a.ts", join(dir, "src/old"));
      at(dir, 1, "add", "-A");
      at(dir, 1, "commit", "-q", "--amend", "--no-edit");
      git(dir, "checkout", "-q", "-B", "topic");
      const id = git(dir, "rev-parse", "HEAD");
      // `topic` adds a gitlink and `main` a symlink; each merges the other's; `main` removes both.
      git(dir, "update-index", "--add", "--cacheinfo", `160000,${id},src/sub`);
      mkdirSync(join(dir, "src/sub"));
      const mine = { "src/more.ts": "more\n".repeat(3) };
      write(dir, mine);
      git(dir, "add", "src/more.ts");
      at(dir, order.first === "mine" ? 15 : 5, "commit", "-q", "-m", "feat(S-041): sub");
      const ours = git(dir, "rev-parse", "HEAD");
      on(dir, "main");
      symlinkSync("a.ts", join(dir, "src/link"));
      git(dir, "add", "src/link");
      at(dir, 10, "commit", "-q", "-m", "chore: link");
      const other = withId(dir, 10, order.lowest === "theirs", ours);
      merge(dir, 20, ours);
      on(dir, "topic");
      merge(dir, 21, other);
      on(dir, "main");
      git(dir, "rm", "-q", "--cached", "src/sub", "src/link", "src/more.ts");
      at(dir, 40, "commit", "-q", "-m", "chore: remove");
      git(dir, "checkout", "-q", "-f", "topic");
      const r = check(dir);
      expect(r.listed("size"), r.out).toEqual(quoted("src/link", "src/sub"));
      expect(r.gate("size")[0]).toMatch(/^✗ size: 4 changed lines of code \(limit 600: /);
      expect(r.gate("merge")).toEqual([]);
      expect(r.status).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-090 AC2: the locked files that a commit accounts for", () => {
  it("takes a story's spec commit and a valid strengthen commit in every result", () => {
    const own = "tests/acceptance/S-041.own.test.ts";
    const strict = "tests/acceptance/S-042.two-strict.test.ts";
    const more = "tests/acceptance/S-042.more.test.ts";
    const start = plain([THEIRS.locked, MINE.job, THEIRS.job]);
    const dir = repo(start);
    const [mine, theirs] = [edited([THEIRS.job], 5, "topic"), edited([MINE.job], 5, "main")];
    crossed(dir, mine, theirs, ORDERS[0] as Order);
    later(dir, start);
    commit(dir, 41, plain([own]), "test(S-041): lock");
    const subject = "test(S-042): strengthen the oracle with reviewer-written acceptance tests";
    commit(dir, 42, plain([strict]), subject);
    const r = check(dir, { labels: ["judge-change-approved"] });
    expect(r.status, r.out).toBe(0);
    expect(r.gate("oracle")).toEqual(["✓ oracle: no locked file changed"]);
    expect(r.listed("workflow")).toEqual(quoted(MINE.job, THEIRS.job));
    expect(r.listed("trusted")).toEqual(quoted(MINE.job, THEIRS.job));
    // One more file, which no such commit adds.
    commit(dir, 43, plain([more]), "test(S-042): more");
    expect(check(dir).listed("oracle")).toEqual(quoted(more));
  });
});

// ---------------------------------------------------------------------------------------------
const NOT_USED = /merge's result was not used/;
/** What a check says when it judges the merge that changes only these files of the workflow gate. */
function judges(dir: string, files: string[], code: number): void {
  // S-065: the trusted gate lists them too, and asks for its label.
  const r = check(dir, { labels: ["judge-change-approved"] });
  expect(r.gate("merge"), r.out).toEqual([]);
  expect(r.out).not.toMatch(NOT_USED);
  expect(r.listed("workflow"), r.out).toEqual(quoted(...files));
  expect(r.listed("trusted"), r.out).toEqual(quoted(...files));
  expect(r.code, r.out).toBe(code);
  expect(r.status).toBe(0);
}

describe("S-090 AC3: a merge with a conflict, next to one with a result", () => {
  it("judges a file added to a folder that the base branch renamed, where the branch has it", () => {
    const [a, b, same] = ["action/a.sh", "action/b.sh", ".github/workflows/same.yml"];
    const dir = repo(plain([a, b, same]));
    commit(dir, 5, { "action/new.sh": "1\n2\n3\n", ...edited([same], 5, "both") });
    const moved = { [a]: null, [b]: null, "tools/a.sh": text(a), "tools/b.sh": text(b) };
    later(dir, { ...moved, ...edited([same], 5, "both") });
    judges(dir, ["action/new.sh"], 3);
  });

  it("judges a file that both branches renamed, as the git that runs merges it", () => {
    const [was, theirs, mine] = ["action/run.sh", "action/main.sh", "action/topic.sh"];
    const dir = repo(plain([was]));
    commit(dir, 5, { [was]: null, [mine]: text(was) });
    later(dir, { [was]: null, [theirs]: text(was) });
    if (leavesRenamesOut()) return judges(dir, [mine], 40);
    // Such a git stops at a conflict in every merge.
    const r = check(dir);
    expect(r.gate("merge"), r.out).toHaveLength(1);
    expect(r.gate("merge")[0]).toMatch(NOT_USED);
    expect(r.listed("workflow")).toEqual(quoted(was, mine));
    expect(r.code).toBe(80);
  });

  for (const order of ORDERS) {
    for (const side of ["mine", "theirs"] as const) {
      it(`judges the merge from \`${side}\` when it is the only one made (${named(order)})`, () => {
        const [job, same] = [MINE.job, SAME.job];
        const dir = repo(plain([job, same]));
        // The other commit changes a line, `main` takes that back, and `topic` changes it again.
        const change = edited([job], 5, "first");
        const [mine, theirs] = side === "mine" ? [{}, change] : [change, {}];
        crossed(dir, { "docs/mine.md": "x\n", ...mine }, { "docs/x.md": "x\n", ...theirs }, order);
        later(dir, { ...plain([job]), ...edited([same], 5, "both") });
        commit(dir, 41, { ...edited([job], 5, "again"), ...edited([same], 5, "both") });
        judges(dir, [job], 2);
      });
    }
  }
});

// ---------------------------------------------------------------------------------------------
describe("S-090 AC3: a merge that git cannot make", () => {
  /**
   * A crossed history in which one merge alone reads a version of CODE that the clone lacks: the
   * merge from `mine` or from `theirs`, which did not change the file, or git's default merge,
   * which first merges the two versions.
   */
  type Without = "mine" | "theirs" | "default";
  const CODE = "src/core.ts";
  function lacks(without: Without, order: Order, onMain: Files = {}, onTopic: Files = {}) {
    const start = plain([CODE, MINE.job, THEIRS.job]);
    const dir = repo(start);
    const mine: Record<number, string> = without === "mine" ? {} : { 5: "topic" };
    const theirs: Record<number, string> = without === "theirs" ? {} : { 30: "main" };
    const bases = crossed(
      dir,
      { [CODE]: text(CODE, mine), ...edited([THEIRS.job], 5, "topic") },
      { [CODE]: text(CODE, theirs), ...edited([MINE.job], 5, "main") },
      order,
    );
    const both = { ...mine, ...theirs };
    later(dir, { ...start, [CODE]: text(CODE, { ...both, 12: "main" }), ...onMain });
    commit(dir, 41, { [CODE]: text(CODE, { ...both, 20: "topic" }), ...onTopic });
    const part = git(dir, "merge-base", bases.mine, bases.theirs);
    const blob = git(dir, "rev-parse", `${{ ...bases, default: part }[without]}:${CODE}`);
    rmSync(join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    return { dir, blob };
  }
  const LISTS = {
    mine: [THEIRS.job],
    theirs: [MINE.job],
    default: [MINE.job, THEIRS.job],
  };

  for (const without of ["mine", "theirs", "default"] as const) {
    for (const order of ORDERS.slice(1, 3)) {
      it(`judges the others, and says so (${without}, ${named(order)})`, () => {
        // With `main` as each merge leaves it, but for one line of CODE, the others have one result.
        const kept = { ...edited([THEIRS.job], 5, "topic"), ...edited([MINE.job], 5, "main") };
        for (const [onMain, jobs] of [
          [{}, LISTS[without]],
          [kept, []],
        ] as const) {
          const { dir, blob } = lacks(without, order, onMain);
          const r = check(dir, { labels: ["judge-change-approved"] });
          expect(r.gate("merge"), r.out).toHaveLength(1);
          expect(r.gate("merge")[0]).toMatch(/^! merge: .*not (?:be )?made/);
          expect(r.gate("merge")[0]).toContain(blob);
          expect(r.gate("merge")[0]).not.toMatch(NOT_USED);
          expect(r.listed("workflow"), r.out).toEqual(quoted(...jobs));
          expect(r.listed("trusted"), r.out).toEqual(quoted(...jobs));
          // The line of CODE, and that of one of the jobs.
          expect(r.code).toBe(jobs.length > 0 ? 4 : 2);
          expect(r.status).toBe(0);
        }
      });
    }
  }

  it("prints what it prints without a result, when the others are conflicts", () => {
    for (const without of ["mine", "default"] as const) {
      const clash = "docs/clash.md";
      const order = ORDERS[2] as Order;
      const { dir, blob } = lacks(without, order, { [clash]: "main\n" }, { [clash]: "topic\n" });
      const r = check(dir, { labels: ["judge-change-approved"] });
      const why =
        without === "default"
          ? `git merge-tree failed: fatal: unable to read blob object ${blob} (if an object is missing: git fetch --refetch --no-filter)`
          : "git finds a conflict or cannot read an object; merge the base branch into this one first";
      const by = git(dir, "rev-parse", "main").slice(0, 7);
      expect(r.lines, r.out).toEqual([
        "✓ oracle: no locked file changed",
        `✓ size: ${without === "default" ? 6 : 4} changed lines of code (limit 600: limits.max_pr_changed_lines, the smaller of the merge base and HEAD, of base branch (${by}); set by base branch and merge base and HEAD)`,
        "    1 changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)",
        "✓ story: references S-041",
        "! workflow: the pull request changes the job that judges it; review these files with care:",
        `      "${THEIRS.job}"`,
        `      "${MINE.job}"`,
        "✓ trusted: files or keys the judge trusts changed, allowed by the label judge-change-approved:",
        `      "${THEIRS.job}" (how the locked tests run)`,
        `      "${MINE.job}" (how the locked tests run)`,
        `! merge: the merge's result was not used: ${why}`,
      ]);
      expect(r.status).toBe(0);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-090 AC4: one result, that of git's default merge", () => {
  const MOVED = ".github/workflows/main.yml";
  const LISTS = (job: string, code: number, not: number, by: string) => [
    "✗ oracle: locked files changed without the label oracle-change-approved:",
    `      "${MINE.locked}" (a file that belongs to no story)`,
    `✓ size: ${code} changed lines of code (limit 600: limits.max_pr_changed_lines, the smaller of the merge base and HEAD${by})`,
    `    ${not} changed lines not counted (tests, docs, root Markdown, .sprint, package-lock.json; ADR 0009)`,
    "✓ story: references S-041",
    "! workflow: the pull request changes the job that judges it; review these files with care:",
    `      "${job}"`,
    "✗ trusted: files or keys the judge trusts changed, without the label judge-change-approved:",
    `      "${job}" (how the locked tests run)`,
    `      "${SETUP}" (a setup file of the ${by ? "base branch" : "merge base"}'s Vitest configuration)`,
    "✗ exceptions: files under .sprint/exceptions/ changed without the label exception-approved (a maintainer reviews each one and sets the label):",
    `      "${MINE.record}"`,
  ];
  const FILES = [MINE.record, MINE.job, MINE.locked, MINE.code, SETUP];
  /** Expects these lines and no other. */
  function prints(dir: string, job: string, code: number, not: number, contains = false): void {
    const by = git(dir, "rev-parse", "main").slice(0, 7);
    const from = `, of base branch (${by}); set by base branch and merge base and HEAD`;
    const r = check(dir);
    expect(r.lines, r.out).toEqual(LISTS(job, code, not, contains ? "" : from));
    expect(r.status).toBe(1);
  }

  it("keeps every line when the base branch gave a file another name", () => {
    const dir = repo(plain(FILES));
    commit(dir, 5, edited(FILES, 5, "topic"));
    // Without looking for renames, git finds a conflict in this file.
    later(dir, { [MINE.job]: null, [MOVED]: text(MINE.job) });
    prints(dir, MOVED, 4, 6);
  });

  for (const order of ORDERS.slice(1, 3)) {
    it(`keeps every line when each merge has the same result (${named(order)})`, () => {
      const dir = repo(plain([...FILES, NONE.job]));
      crossed(dir, { "docs/a.md": "a\n" }, edited([NONE.job], 5, "main"), order);
      later(dir, edited([NONE.job], 5, "later"));
      commit(dir, 41, edited(FILES, 5, "topic"));
      prints(dir, MINE.job, 4, 6);
    });

    it(`keeps every line when the merge from each base is a conflict (${named(order)})`, () => {
      const dir = repo(plain([...FILES, NONE.code, SAME.code]));
      // Each branch changed a line once more after the other had merged it, one file for each.
      const mine = edited([NONE.code], 5, "topic");
      crossed(dir, mine, edited([SAME.code], 5, "main"), order);
      later(dir, edited([SAME.code], 5, "later"));
      commit(dir, 41, { ...edited(FILES, 5, "topic"), ...edited([NONE.code], 5, "again") });
      prints(dir, MINE.job, 6, 6);
    });
  }

  it("keeps every line of a branch that contains the base branch's current commit", () => {
    const dir = repo(plain([...FILES, NONE.job]));
    later(dir, edited([NONE.job], 5, "later"));
    commit(dir, 41, edited(FILES, 5, "topic"));
    merge(dir, 42, "main");
    prints(dir, MINE.job, 4, 6, true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("S-090 AC6: the docs", () => {
  for (const doc of ["docs/limitations.md", "docs/security/threat-model.md", ".sprint/README.md"]) {
    it(`${doc} says which merges the gates judge, and what is known of GitHub's`, () => {
      const parts = readFileSync(resolve(doc), "utf8").split(/\n+/);
      const about = parts.filter((line) => /S-090/.test(line)).join("\n");
      for (const words of [
        /default merge/,
        /each merge base/,
        /renames/,
        /GitHub/,
        /squash/i,
        /rebase/i,
        /not (?:been )?checked/i,
        /2\.50/,
        /leaves one merge/i,
      ])
        expect(about, String(words)).toMatch(words);
    });
  }
});
