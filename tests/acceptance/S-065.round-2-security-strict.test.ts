// Strict acceptance tests for S-065 (ADR 0008, round 2, security review): AC2 holds for every
// form of a line that git reads as attributes. Each change below gives a locked file, whose text
// attribute is unset at the merge base, the word "unset" as that attribute's value, and checkout
// then writes other bytes.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LABEL = "judge-change-approved";
const LOCKED = "tests/acceptance/S-901.kappa.test.ts";
const EOL = "* text=auto eol=crlf\n";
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

function commit(dir: string) {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat(S-901): a change");
}

/** main leaves the locked file's text attribute unset; `edit` changes a topic branch. */
function change(edit: (dir: string) => void): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  const files = {
    ".gitattributes": `${EOL}*.test.ts -text\n`,
    ".sprint/workflow.yaml":
      'version: 1\noracle:\n  protected_paths: ["tests/acceptance/**"]\nlimits:\n  max_pr_changed_lines: 600\n',
    ".sprint/stories/S-901.md": '---\nid: S-901\ntitle: "Fixture"\n---\n',
    [LOCKED]: "one\ntwo\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  commit(dir);
  git(dir, "checkout", "-q", "-b", "topic");
  edit(dir);
  commit(dir);
  return dir;
}

function checkPr(dir: string) {
  const event = join(temp(), "event.json");
  const sha = (rev: string) => git(dir, "rev-parse", rev).trim();
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "S-901 fixture change",
        body: "",
        labels: [],
        base: { ref: "main", sha: sha("main") },
        head: { ref: "topic", sha: sha("HEAD") },
      },
    }),
  );
  const r = spawnSync("node", [CLI, "check", "pr", "--dir", dir], {
    env: { ...ENV, LC_ALL: "C.UTF-8", GITHUB_EVENT_PATH: event },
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

const top = (text: string) => (dir: string) =>
  writeFileSync(join(dir, ".gitattributes"), Buffer.from(text, "latin1"));

describe("S-065 AC2, strict: every form of a line that git reads as attributes", () => {
  it.each([
    ["a quoted pattern with no blank after it", top(`${EOL}"*.test.ts"text=unset\n`)],
    ["a NUL byte after the value", top(`${EOL}*.test.ts text=unset\0\n`)],
    ["a pattern that is not UTF-8", top(`${EOL}*.test.t[s\xff] text=unset\n`)],
    [
      "a symbolic link, whose own text git reads",
      (dir: string) =>
        symlinkSync("acceptance/*.test.ts text=unset", join(dir, "tests/.gitattributes")),
    ],
  ])(
    "asks for the label: %s",
    (_form, edit) => {
      const dir = change(edit);
      expect(checkedOut(dir)).toBe("one\r\ntwo\r\n");
      const r = checkPr(dir);
      expect(r.output).toContain("✗ trusted:");
      expect(r.output).toContain(LABEL);
      expect(r.status).toBe(1);
    },
    120_000,
  );
});
