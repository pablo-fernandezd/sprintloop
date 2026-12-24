import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Git } from "../../../../src/gates/dod/oracle.js";
import {
  checkPullRequest,
  currentCommit,
  gitSupportsAttrSource,
  readConfig,
  validated,
} from "../../../../src/gates/pr/check.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "U",
  GIT_AUTHOR_EMAIL: "u@example.invalid",
  GIT_COMMITTER_NAME: "U",
  GIT_COMMITTER_EMAIL: "u@example.invalid",
};
const git = (dir: string, ...args: string[]) =>
  spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV }).stdout.trim();

const WORKFLOW = (paths: string) =>
  `version: 1\nstates:\n  - id: a\noracle:\n  protected_paths: ${paths}\nlimits:\n  max_pr_changed_lines: 600\n`;

/** A repo whose main has `workflow`, with one more commit on HEAD. */
function repo(workflow: string): { dir: string; base: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), "spl-pr-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, ".sprint", "stories"), { recursive: true });
  writeFileSync(join(dir, ".sprint", "workflow.yaml"), workflow);
  writeFileSync(join(dir, ".sprint", "stories", "S-001.md"), "---\nid: S-001\n---\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  const base = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat");
  return { dir, base, head: git(dir, "rev-parse", "HEAD") };
}

const pr = (base: string, head: string) => ({
  number: 1,
  title: "S-001 x",
  body: "",
  labels: [],
  baseSha: base,
  headSha: head,
});

describe("validated", () => {
  it("fails closed on an empty or malformed protected_paths", () => {
    const limits = { max_pr_changed_lines: 10 };
    expect(() => validated({ oracle: { protected_paths: [] }, limits }, "HEAD")).toThrow(
      /non-empty/,
    );
    expect(() => validated({ oracle: { protected_paths: [""] }, limits }, "HEAD")).toThrow();
    expect(() => validated({ limits }, "HEAD")).toThrow();
    expect(validated({ oracle: { protected_paths: ["t/**"] }, limits }, "HEAD")).toEqual({
      patterns: ["t/**"],
      limit: 10,
    });
  });
});

describe("readConfig", () => {
  /** Commits `workflow` (null: no such file) on top of HEAD, and returns the commit. */
  const next = (dir: string, workflow: string | null) => {
    const file = join(dir, ".sprint", "workflow.yaml");
    if (workflow === null) rmSync(file);
    else writeFileSync(file, workflow);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--allow-empty", "-m", "config");
    return git(dir, "rev-parse", "HEAD");
  };
  const limited = (paths: string, limit: number) =>
    WORKFLOW(paths).replace("max_pr_changed_lines: 600", `max_pr_changed_lines: ${limit}`);

  it("joins the paths and takes the smallest limit of the commits it reads", () => {
    const { dir, base } = repo(limited('["a/**"]', 30));
    const baseSha = next(dir, limited('["b/**"]', 10));
    const head = next(dir, limited('["c/**"]', 20));
    const g = new Git(dir);
    expect(readConfig(g, "", base, head)).toEqual({
      patterns: ["a/**", "c/**"],
      limit: 20,
      limitFrom: ["HEAD"],
    });
    const all = readConfig(g, "", base, head, [{ rev: baseSha, from: "base.sha" }]);
    expect([...all.patterns].sort()).toEqual(["a/**", "b/**", "c/**"]);
    expect([all.limit, all.limitFrom]).toEqual([10, ["base.sha"]]);
  });

  it("leaves out a base commit without the file, and fails on one that is not valid", () => {
    const { dir, base } = repo(limited('["a/**"]', 30));
    const none = next(dir, null);
    const bad = next(dir, "limits: [\n");
    const head = next(dir, limited('["c/**"]', 20));
    const g = new Git(dir);
    expect(readConfig(g, "", none, head)).toEqual({
      patterns: ["c/**"],
      limit: 20,
      limitFrom: ["HEAD"],
    });
    expect(readConfig(g, "", base, head, [{ rev: none, from: "base.sha" }]).limitFrom).toEqual([
      "HEAD",
    ]);
    expect(() => readConfig(g, "", base, head, [{ rev: bad, from: "base branch" }])).toThrow(
      /^base branch: .*does not parse/,
    );
  });
});

describe("currentCommit", () => {
  it("reads the branch's own ref, and tells an absent ref from one that names no commit", () => {
    const { dir, base, head } = repo(WORKFLOW('["a/**"]'));
    const g = new Git(dir);
    git(dir, "update-ref", "refs/remotes/origin/release/1", base);
    git(dir, "update-ref", "refs/remotes/origin/-x", head);
    expect(currentCommit(g, "release/1")).toBe(base);
    expect(currentCommit(g, "-x")).toBe(head);
    // No such ref: another name, a folder of refs, and revision syntax.
    for (const name of ["main", "release", "-x~1"]) {
      const read = () => currentCommit(g, name);
      if (name === "-x~1") expect(read).toThrow(/names no commit/);
      else expect(read()).toBeUndefined();
    }
    git(dir, "symbolic-ref", "refs/remotes/origin/gone", "refs/remotes/origin/none");
    git(dir, "update-ref", "refs/remotes/origin/tree", git(dir, "rev-parse", "HEAD^{tree}"));
    writeFileSync(join(dir, ".git/refs/remotes/origin/broken"), "no id\n");
    for (const name of ["gone", "tree", "broken"]) {
      expect(() => currentCommit(g, name), name).toThrow(/names no commit/);
    }
  });
});

describe("checkPullRequest", () => {
  it("passes a clean pull request", () => {
    const { dir, base, head } = repo(WORKFLOW('["tests/acceptance/**"]'));
    expect(checkPullRequest(dir, pr(base, head)).every((g) => g.ok)).toBe(true);
  });

  it("fails the oracle and size gates when protected_paths is empty", () => {
    const { dir, base, head } = repo(WORKFLOW("[]"));
    const gates = checkPullRequest(dir, pr(base, head));
    expect(gates.find((g) => g.name === "oracle")?.ok).toBe(false);
    expect(gates.find((g) => g.name === "size")?.ok).toBe(false);
  });

  it("says that the install refuses the files, only when it does", () => {
    const line = /^the install of the locked tests refuses these files: /;
    for (const integrity of ["sha512-AA==", "sha1-AA=="]) {
      const { dir, base } = repo(WORKFLOW('["tests/acceptance/**"]'));
      const resolved = "https://registry.npmjs.org/vitest/-/vitest-1.0.0.tgz";
      const packages = { "node_modules/vitest": { version: "1.0.0", resolved, integrity } };
      writeFileSync(
        join(dir, "package-lock.json"),
        JSON.stringify({ lockfileVersion: 3, packages }),
      );
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "lock");
      const gates = checkPullRequest(dir, pr(base, git(dir, "rev-parse", "HEAD")));
      const workflow = gates.find((g) => g.name === "workflow");
      expect(workflow?.ok).toBe(true);
      expect(workflow?.notice).toBe(true);
      expect(workflow?.details[1]).toMatch(/node_modules\/vitest" \(changed/);
      expect(line.test(workflow?.details.at(-1) ?? "")).toBe(integrity.startsWith("sha1-"));
    }
  });

  describe("with two merge bases", () => {
    const CONFIG = "vitest.config.ts";
    const JOB = ".github/workflows/ci.yml";
    const SPEC = "tests/acceptance/S-001.a.test.ts";
    const MORE = "tests/acceptance/S-001.b.test.ts";
    const config = (seconds: number) =>
      `export default { test: { testTimeout: ${seconds * 1000} } };\n`;

    /** Runs git with the author and committer dates at `minute`. */
    const at = (dir: string, minute: number, ...args: string[]) => {
      const date = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
      const env = { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const commit = (dir: string, minute: number, files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
      at(dir, minute, "add", "-A");
      at(dir, minute, "commit", "-q", "--allow-empty", "-m", "files");
      return at(dir, minute, "rev-parse", "HEAD");
    };
    /**
     * `topic` and `main` have each merged a commit of the other: `mine` is topic's, made at the
     * given minute, and `theirs` is main's, made at minute 10. `topic` also has a commit with the
     * files `topic`, dated minute 2, and is checked out.
     */
    const crossed = (
      minute: number,
      main: Record<string, string>,
      topic = {},
      start = {},
      mine = {},
    ) => {
      const dir = mkdtempSync(join(tmpdir(), "spl-pr-"));
      dirs.push(dir);
      at(dir, 0, "init", "-q", "-b", "main");
      commit(dir, 1, {
        ".sprint/workflow.yaml": WORKFLOW('["tests/acceptance/**"]'),
        ".sprint/stories/S-001.md": "---\nid: S-001\n---\n",
        [CONFIG]: config(1),
        [JOB]: "name: one\n",
        ...start,
      });
      at(dir, 1, "checkout", "-q", "-b", "topic");
      const own = commit(dir, minute, { "docs/mine.md": "mine\n", ...mine });
      if (Object.keys(topic).length > 0) commit(dir, 2, topic);
      at(dir, 1, "checkout", "-q", "main");
      const theirs = commit(dir, 10, main);
      at(dir, 30, "merge", "-q", "--no-ff", "-m", "Merge", own);
      at(dir, 1, "update-ref", "refs/remotes/origin/main", "main");
      at(dir, 1, "checkout", "-q", "topic");
      at(dir, 31, "merge", "-q", "--no-ff", "-m", "Merge", theirs);
      const bases = at(dir, 1, "merge-base", "--all", "main", "HEAD").split("\n");
      expect(bases.sort()).toEqual([own, theirs].sort());
      return dir;
    };
    const gatesOf = (dir: string) => {
      const [base, head] = [git(dir, "rev-parse", "main"), git(dir, "rev-parse", "HEAD")];
      const gates = checkPullRequest(dir, { ...pr(base, head), baseRef: "main" });
      return (name: string) => gates.find((g) => g.name === name);
    };

    // The dates decide which merge base git names first.
    for (const [which, minute] of [
      ["older", 5],
      ["newer", 20],
    ] as const) {
      it(`compares the trusted files and the workflow with both: topic's is the ${which}`, () => {
        const dir = crossed(minute, { [CONFIG]: config(2), [JOB]: "name: two\n" });
        commit(dir, 40, { [CONFIG]: config(1), [JOB]: "name: one\n" });
        const gate = gatesOf(dir);
        expect(gate("trusted")?.ok).toBe(false);
        expect(gate("trusted")?.details.join("\n")).toContain(CONFIG);
        expect(gate("workflow")?.notice).toBe(true);
        const named = gate("workflow")?.details.filter((d) => d.includes(JOB));
        expect(named).toHaveLength(1);
      });

      it(`judges a story from the one that knows it: topic's is the ${which}`, () => {
        const spec = { [SPEC]: "// a\n" };
        const dir = crossed(minute, spec, { ...spec, [MORE]: "// b\n" });
        const oracle = gatesOf(dir)("oracle");
        expect(oracle?.ok).toBe(false);
        const listed = oracle?.details.slice(1) ?? [];
        expect(listed).toHaveLength(1);
        expect(listed[0]).toContain(JSON.stringify(MORE));
      });
    }

    it("says when a count over the limit is not that of every result", () => {
      const more = (name: string, n: number) => ({ [`src/${name}.ts`]: `${name}\n`.repeat(n) });
      const ways =
        /more than one way, .* largest count: merging the base branch into it leaves one/;
      // `main` takes back what it had added; `topic`, which merged it, still has it.
      const dir = crossed(5, more("theirs", 590));
      at(dir, 40, "checkout", "-q", "main");
      at(dir, 40, "rm", "-q", "src/theirs.ts");
      commit(dir, 40, {});
      at(dir, 40, "update-ref", "refs/remotes/origin/main", "main");
      at(dir, 40, "checkout", "-q", "topic");
      for (const [lines, count] of [
        [10, 600],
        [11, 601],
      ] as const) {
        commit(dir, 41, more("mine", lines));
        const size = gatesOf(dir)("size");
        expect(size?.details[0]).toMatch(new RegExp(`^${count} changed lines of code `));
        expect(size?.ok).toBe(count === 600);
        expect(ways.test(size?.details[0] ?? "")).toBe(count > 600);
        expect(size?.details).toHaveLength(2);
      }
      // Not when only a symlink fails the gate.
      symlinkSync("mine.ts", join(dir, "src/link"));
      commit(dir, 41, more("mine", 1));
      const linked = gatesOf(dir)("size");
      expect(linked?.ok).toBe(false);
      expect(linked?.details[0]).toMatch(/^592 changed lines of code \(limit 600: /);
      expect(linked?.details[0]).not.toMatch(ways);
      rmSync(join(dir, "src/link"));
      commit(dir, 41, more("mine", 11));
      // As the line says: with the base branch merged, there is one merge to judge.
      at(dir, 42, "merge", "-q", "--no-ff", "-m", "Merge", "main");
      expect(gatesOf(dir)("size")?.details[0]).toMatch(/^11 changed lines of code \(limit 600: /);
      commit(dir, 43, more("mine", 700));
      const size = gatesOf(dir)("size");
      expect(size?.details[0]).toMatch(/^700 changed lines of code \(over the limit of 600: /);
      expect(size?.details[0]).not.toMatch(ways);
    });

    describe("with a file whose attributes both branches change", () => {
      const FILE = "tests/acceptance/a (attribute 1.ts";
      const attributes = (first: string, last: string) => ({
        ".gitattributes": `${first}\n${"#\n".repeat(20)}${last}\n`,
      });
      const [mine, theirs] = ["tests/acceptance/a* text", "tests/acceptance/a* -text eol=l\u2028f"];
      /** `main` goes on with these files, and `topic` with those; the trusted gate's lines. */
      const lines = (main: Record<string, string>, topic: Record<string, string>) => {
        const start = { [FILE]: "a\n", ...attributes("#", "#") };
        const dir = crossed(5, attributes("#", theirs), {}, start, attributes(mine, "#"));
        at(dir, 40, "checkout", "-q", "main");
        commit(dir, 40, main);
        at(dir, 40, "update-ref", "refs/remotes/origin/main", "main");
        at(dir, 40, "checkout", "-q", "topic");
        commit(dir, 41, topic);
        const gate = gatesOf(dir);
        expect(gate("trusted")?.ok).toBe(false);
        expect(gate("merge") === undefined).toBe(main["src/a.ts"] === undefined);
        return gate("trusted")?.details.slice(1);
      };

      it("has one line for it, with what each merge changes", () => {
        const at = "unspecified at the base branch";
        const [one, two] = [
          `text: ${at}, set at the merge`,
          `text: ${at}, unset at the merge; eol: ${at}, "l\u2028f" at the merge`,
        ];
        const [line, ...more] = lines(attributes("#", "#"), {}) ?? [];
        expect(more).toEqual([]);
        expect([
          `  "${FILE}" (attribute ${one}; or ${two})`,
          `  "${FILE}" (attribute ${two}; or ${one})`,
        ]).toContain(line);
      });

      it("has a line for each merge base when no merge has a result", () => {
        const last = attributes(mine, theirs.replace("l\u2028f", "crlf"));
        expect(lines({ "src/a.ts": "main\n" }, { "src/a.ts": "topic\n", ...last })?.sort()).toEqual(
          [
            `  "${FILE}" (attribute eol: "l\u2028f" at the merge base, crlf at HEAD)`,
            `  "${FILE}" (attribute text: set at the merge base, unset at HEAD; eol: unspecified at the merge base, crlf at HEAD)`,
          ],
        );
      });
    });

    it("passes a branch that changed none of them", () => {
      const dir = crossed(5, { [SPEC]: "// a\n", "docs/theirs.md": "theirs\n" });
      const gate = gatesOf(dir);
      expect(gate("oracle")?.details).toEqual(["no locked file changed"]);
      expect(gate("trusted")).toBeUndefined();
      expect(gate("workflow")?.notice).toBeUndefined();
    });
  });

  it("refuses a HEAD that is not the pull request head", () => {
    const { dir, base } = repo(WORKFLOW('["tests/acceptance/**"]'));
    expect(() => checkPullRequest(dir, pr(base, base))).toThrow(/not the pull request head/);
  });
});

describe("gitSupportsAttrSource", () => {
  it("accepts git 2.40 or later (the option itself came with 2.41)", () => {
    expect(gitSupportsAttrSource("git version 2.40.0")).toBe(true);
    expect(gitSupportsAttrSource("git version 2.43.0")).toBe(true);
    expect(gitSupportsAttrSource("git version 3.0.1")).toBe(true);
    expect(gitSupportsAttrSource("git version 2.39.5 (Apple Git-154)")).toBe(false);
    expect(gitSupportsAttrSource("git version 2.34.1")).toBe(false);
    expect(gitSupportsAttrSource("garbage")).toBe(false);
  });
});
