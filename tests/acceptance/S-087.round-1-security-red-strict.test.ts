// S-087 AC1, AC2, added in review (ADR 0008): whatever names the branch gives to files of its own,
// the gates judge what the merge changes on the base branch's current commit: they list the same
// paths, ask for the same labels, and the size gate does not pass with fewer lines than the merge
// changes. Locked oracle: do not edit.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s087r-")));
  dirs.push(dir);
  return dir;
}
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}

/** Files by path from the top: text, or null for no such file. */
type Files = Record<string, string | null>;
function commit(dir: string, files: Files): string {
  for (const [path, content] of Object.entries(files)) {
    rmSync(join(dir, path), { force: true });
    if (content === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: fixture");
  return git(dir, "rev-parse", "HEAD");
}
/** 60 lines that name the file; the branch has changed the last `edited` of them. */
const text = (name: string, edited = 0) =>
  Array.from({ length: 60 }, (_, i) => `${i < 60 - edited ? name : "branch"} ${i}\n`).join("");

const WORKFLOW =
  'version: 1\nstates:\n  - id: in_progress\ntransitions: []\noracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 30\n';
const STORY =
  '---\nid: S-041\ntitle: "Fixture"\nepic: E1\nstatus: in_progress\nrisk: low\nscope:\n  include: ["src/**"]\n---\n\n- **AC1.** Given a, When b, Then c.\n';
/** Files of the project, and the names that the base branch gives them later. */
const NAMES = {
  "notes/a.txt": ".sprint/exceptions/X-001.md",
  "notes/b.txt": ".github/workflows/ci.yml",
  "notes/c.txt": "tests/acceptance/help.ts",
  "docs/guide.md": "src/guide.ts",
};
const each = (edited?: number): Files =>
  Object.fromEntries(Object.keys(NAMES).map((p) => [p, text(p, edited)]));

/** A clone whose base branch has given the files other names since the branch changed them. */
function repo(): { dir: string; start: string; tip: string } {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  const files = { ".sprint/workflow.yaml": WORKFLOW, ".sprint/stories/S-041.md": STORY };
  const start = commit(dir, { ...files, ...each() });
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, each(20));
  git(dir, "checkout", "-q", "main");
  const moved = Object.entries(NAMES).flatMap(([was, is]): [string, string | null][] => [
    [was, null],
    [is, text(was)],
  ]);
  const tip = commit(dir, Object.fromEntries(moved));
  git(dir, "update-ref", "refs/remotes/origin/main", "main");
  git(dir, "checkout", "-q", "topic");
  return { dir, start, tip };
}

function check(dir: string, baseSha: string) {
  const event = join(temp(), "event.json");
  const pull = {
    number: 7,
    title: "S-041 fixture change",
    body: "",
    labels: [],
    base: { ref: "main", sha: baseSha },
    head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
  };
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: pull }));
  const args = [CLI, "check", "pr", "--dir", dir, "--event", event];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV });
  const gate = (name: string) => {
    const [, mark, rest = ""] =
      new RegExp(`^(\\S) ${name}: .*\\n((?: {4}.*\\n)*)`, "m").exec(r.stdout) ?? [];
    const paths = [...rest.matchAll(/^ {6}"([^"]*)"/gm)].map((m) => m[1]);
    return { mark, paths };
  };
  return { status: r.status, gate, out: r.stdout + r.stderr };
}

describe("S-087 AC1, AC2: the merge is judged whatever the branch calls its own files", () => {
  const OWN: [string, (rev: string) => string][] = [
    ["a plain name", () => "own.txt"],
    ["the base commit's id", (rev) => rev],
    ["a folder with the base commit's id", (rev) => `${rev}/own.txt`],
  ];
  for (const [what, name] of OWN) {
    it(`lists what the merge changes, with ${what}`, () => {
      const { dir, start, tip } = repo();
      commit(dir, { [name(tip)]: "" });
      for (const baseSha of [start, tip]) {
        const r = check(dir, baseSha);
        expect(r.status, r.out).toBe(1);
        expect(r.gate("oracle").mark, r.out).toBe("✗");
        expect(r.gate("oracle").paths).toContain(NAMES["notes/c.txt"]);
        expect(r.gate("exceptions").mark, r.out).toBe("✗");
        expect(r.gate("exceptions").paths).toEqual([NAMES["notes/a.txt"]]);
        expect(r.gate("workflow").paths, r.out).toEqual([NAMES["notes/b.txt"]]);
        // 20 lines out and 20 in, in a file that is now code: over the limit of 30.
        expect(r.gate("size").mark, r.out).toBe("✗");
      }
    });
  }
});
