// Strict acceptance tests for S-065 (ADR 0008, round 4, security review): AC2's protected paths
// are the ones that the gates judge by (S-068), so a path that only the base branch's current
// commit protects counts too, whichever commit the event names as the base.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LABEL = "judge-change-approved";
const LOCKED = "locked/kappa.ts";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-s065-strict-"));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(dir: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat(S-901): a change");
  return git(dir, "rev-parse", "HEAD");
}

const workflow = (...folders: string[]) =>
  `version: 1\noracle:\n  protected_paths: ${JSON.stringify(folders.map((f) => `${f}/**`))}\nlimits:\n  max_pr_changed_lines: 600\n`;

/** A topic that sets an attribute of LOCKED, and a later commit of main with its own rules. */
function behind(rules: string) {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  const fork = commit(dir, {
    ".sprint/workflow.yaml": workflow("tests/acceptance"),
    ".sprint/stories/S-901.md": '---\nid: S-901\ntitle: "Fixture"\n---\n',
    "tests/acceptance/S-901.kappa.test.ts": "one\n",
    [LOCKED]: "one\n",
  });
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, { ".gitattributes": "locked/* eol=crlf\n" });
  git(dir, "checkout", "-q", "main");
  const tip = commit(dir, { ".sprint/workflow.yaml": rules, "README.md": "one\n" });
  git(dir, "update-ref", "refs/remotes/origin/main", tip);
  git(dir, "checkout", "-q", "topic");
  return { dir, fork, tip };
}

function checkPr(dir: string, base: string) {
  const event = join(temp(), "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901 fixture change",
        body: "",
        labels: [],
        base: { ref: "main", sha: base },
        head: { ref: "topic", sha: git(dir, "rev-parse", "HEAD") },
      },
    }),
  );
  const r = spawnSync("node", [CLI, "check", "pr", "--dir", dir], {
    env: { ...ENV, LC_ALL: "C.UTF-8", GITHUB_EVENT_PATH: event },
    encoding: "utf8",
  });
  return { status: r.status, output: r.stdout + r.stderr };
}

describe("S-065 AC2, strict: the protected paths of the base branch's current commit", () => {
  it("names a file that only that commit protects, whichever base the event names", () => {
    const { dir, fork, tip } = behind(workflow("tests/acceptance", "locked"));
    for (const base of [fork, tip]) {
      const r = checkPr(dir, base);
      expect(r.output).toContain(`"${LOCKED}"`);
      expect(r.output).toContain("eol");
      expect(r.output).toContain(LABEL);
      expect(r.status).toBe(1);
    }
  }, 120_000);

  it("says nothing of a file that no commit protects", () => {
    const { dir, fork, tip } = behind(workflow("tests/acceptance"));
    for (const base of [fork, tip]) {
      const r = checkPr(dir, base);
      expect(r.output).not.toContain(LOCKED);
      expect(r.output).not.toContain(LABEL);
      expect(r.status).toBe(0);
    }
  }, 120_000);
});
