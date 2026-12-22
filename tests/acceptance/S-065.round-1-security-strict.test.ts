// Strict acceptance tests for S-065 (ADR 0008, round 1, security review): AC2 compares the state
// that git gives an attribute. An attribute that is unset (`-text`) and one whose value is the
// word "unset" (`text=unset`) are two states, and checkout treats them differently.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LABEL = "judge-change-approved";
const LOCKED = "tests/acceptance/S-901.kappa.test.ts";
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
  return r.stdout;
}

function commit(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat(S-901): a change");
}

/** main with `before` as its .gitattributes, and a topic branch that changes it to `after`. */
function change(before: string, after: string): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, {
    ".gitattributes": before,
    ".sprint/workflow.yaml":
      'version: 1\noracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 600\n',
    ".sprint/stories/S-901.md": '---\nid: S-901\ntitle: "Fixture"\n---\n',
    [LOCKED]: "one\ntwo\n",
  });
  git(dir, "checkout", "-q", "-b", "topic");
  commit(dir, { ".gitattributes": after });
  return dir;
}

function checkPr(dir: string, labels: string[]) {
  const event = join(temp(), "event.json");
  const sha = (rev: string) => git(dir, "rev-parse", rev).trim();
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901 fixture change",
        body: "",
        labels: labels.map((name) => ({ name })),
        base: { ref: "main", sha: sha("main") },
        head: { ref: "topic", sha: sha("HEAD") },
      },
    }),
  );
  const r = spawnSync("node", [CLI, "check", "pr", "--dir", dir], {
    env: { ...ENV, GITHUB_EVENT_PATH: event },
    encoding: "utf8",
  });
  return { status: r.status, output: r.stdout + r.stderr };
}

/** The bytes that a fresh checkout of the topic branch writes for the locked file. */
function checkedOut(dir: string): string {
  const copy = join(temp(), "copy");
  git(dir, "clone", "-q", "--branch", "topic", dir, copy);
  return readFileSync(join(copy, LOCKED), "utf8");
}

describe("S-065 AC2, strict: an attribute's state and a value of the same word", () => {
  it("asks for the label when an unset text attribute gets the word as its value", () => {
    const dir = change(
      "* text=auto eol=crlf\n*.test.ts -text\n",
      "* text=auto eol=crlf\n*.test.ts text=unset\n",
    );
    expect(checkedOut(dir)).toBe("one\r\ntwo\r\n");
    const r = checkPr(dir, []);
    expect(r.output).toContain("✗ trusted:");
    expect(r.output).toContain(LABEL);
    expect(r.status).toBe(1);
  }, 120_000);

  it("adds nothing when a change leaves such a file's attributes as they were", () => {
    const attributes = "* text=auto eol=crlf\n*.test.ts -text\n";
    const r = checkPr(change(attributes, `${attributes}*.dat -diff\n`), []);
    expect(r.output).not.toContain("trusted:");
    expect(r.status).toBe(0);
  }, 120_000);
});
