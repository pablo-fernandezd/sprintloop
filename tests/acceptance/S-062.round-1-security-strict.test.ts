// S-062 AC2, stricter: the runner notice names an entry whose tarball path belongs to a package
// whose name only starts with the folder's, as AC1 refuses it. Runs `node dist/cli.js check pr`
// on a temp repository, as the locked file does.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist/cli.js");
const REG = "https://registry.npmjs.org/";
const SHA = `sha512-${"A".repeat(86)}==`;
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
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s062s-")));
  dirs.push(dir);
  return dir;
}
function write(dir: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}
function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

type Entry = Record<string, unknown>;
const entry = (path: string): Entry => ({
  version: "1.0.0",
  resolved: `${REG}${path}`,
  integrity: SHA,
});
const lock = (packages: Record<string, Entry>) =>
  JSON.stringify({
    name: "h",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "h", version: "1.0.0", dependencies: { a: "^1.0.0" } }, ...packages },
  });
const GOOD: Record<string, Entry> = {
  "node_modules/a": entry("a/-/a-1.0.0.tgz"),
  "node_modules/@s/b": entry("@s/b/-/b-1.0.0.tgz"),
  "node_modules/x/node_modules/c": entry("c/-/c-1.0.0.tgz"),
};
const STORY = `---
id: S-041
title: "Fixture S-041"
epic: E1
status: in_progress
risk: low
sprint: 1
depends_on: []
scope:
  include: ["src/**", "package-lock.json"]
---

## Acceptance criteria

- **AC1.** Given a, When b, Then c.
`;
const WORKFLOW = `version: 1
states:
  - id: in_progress
transitions: []
gates: {}
oracle:
  protected_paths:
    - "tests/acceptance/**"
limits:
  max_pr_changed_lines: 600
`;

function checkPr(headLock: string): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  write(dir, {
    ".sprint/workflow.yaml": WORKFLOW,
    ".sprint/stories/S-041.md": STORY,
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Fixture epic\n---\n",
    "src/core.ts": "export const core = 1;\n",
    "package-lock.json": lock(GOOD),
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "chore: base");
  git(dir, "checkout", "-q", "-b", "topic");
  write(dir, { "package-lock.json": headLock });
  git(dir, "commit", "-qam", "S-041 change");
  const event = join(temp(), "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      action: "synchronize",
      number: 7,
      pull_request: {
        number: 7,
        title: "S-041 fixture change",
        body: "Fixture body.",
        labels: [],
        base: { ref: "main", sha: git(dir, "rev-parse", "main").trim() },
        head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD").trim() },
      },
    }),
  );
  const r = spawnSync(process.execPath, [CLI, "check", "pr", "--dir", dir], {
    encoding: "utf8",
    env: { ...ENV, GITHUB_EVENT_PATH: event, GITHUB_EVENT_NAME: "pull_request" },
    timeout: 60_000,
  });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

describe("S-062 AC2 (stricter): the notice compares the whole package of the tarball path", () => {
  for (const [key, path] of [
    ["node_modules/a", "ab/-/a-1.0.0.tgz"],
    ["node_modules/@s/b", "@s/bc/-/b-1.0.0.tgz"],
    ["node_modules/x/node_modules/c", "cd/-/c-1.0.0.tgz"],
  ] as const) {
    it(`names ${key} when its tarball path is under ${path.split("/-/")[0]}`, () => {
      const out = checkPr(lock({ ...GOOD, [key]: entry(path) }));
      const lines = out.split("\n").filter((l) => l.includes(`package-lock.json: ${key}"`));
      expect(lines, out).toHaveLength(1);
      expect(lines[0], out).toMatch(/another package's tarball/);
    });
  }
});
