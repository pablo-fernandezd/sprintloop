// Strict tests for S-088, round 1, security (ADR 0008): messages that the locked file does not
// reach with such characters, and every kind of format character in the names that the
// PostToolUse hook prints.
// Every test runs the built CLI (`dist/cli.js`) in a temp folder. As root, the CLI runs as uid 1001,
// since root writes in a closed folder. Hidden characters are written as escapes.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  lchownSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const WJ = "\u2060";
const TIMEOUT = 60_000;
/** Text with characters that a message must not show. */
const ODD = "a\u001b[1mb\n::c\u202ed\u0600\u{e0041}##[e";

const ROOT = process.getuid?.() === 0;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    openAll(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Opens every folder below `dir`, so that it can be removed. */
function openAll(dir: string): void {
  chmodSync(dir, 0o755);
  for (const entry of readdirSync(dir, { withFileTypes: true }))
    if (entry.isDirectory()) openAll(join(dir, entry.name));
}

/** A new folder called `name` in a temp folder of its own. */
function temp(name = "p"): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "s088-strict-")));
  dirs.push(base);
  const dir = join(base, name);
  mkdirSync(dir);
  return dir;
}

function write(dir: string, files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

/** Gives `path` and what it holds to the user that the CLI runs as. */
function giveAway(path: string, isFolder = true): void {
  lchownSync(path, 1001, 1001);
  for (const entry of isFolder ? readdirSync(path, { withFileTypes: true }) : [])
    giveAway(join(path, entry.name), entry.isDirectory());
}

const ENV = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: ENV });

function spl(args: string[], cwd: string, input = "") {
  if (ROOT) for (const dir of dirs) giveAway(dir);
  const home = dirs[0] ?? cwd;
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: { ...ENV, HOME: home, TMPDIR: home },
    ...(ROOT ? { uid: 1001, gid: 1001 } : {}),
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** AC1: no hidden character but a break's own, no `##[`, and no line that starts with `::`. */
function expectSafe(text: string): void {
  const about = JSON.stringify(text);
  const rest = text.replace(/\n|(?<=:)\u2060(?=:)|(?<=#)\u2060(?=#\[)/g, "");
  expect(rest, about).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  expect(text, about).not.toContain("##[");
  expect(text, about).not.toMatch(/^\s*::/m);
}

const story = (status: string) =>
  `---\nid: S-001\ntitle: One\nepic: E1\nstatus: ${status}\nrisk: low\nsprint: 1\nscope:\n  include: ["src/**"]\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n`;

/** A project in a git repository, with its story in the state `status`. */
function project(status: string): string {
  const dir = write(temp(), {
    ".sprint/workflow.yaml": `${JSON.stringify({
      version: 1,
      states: ["backlog", "refined", "in_progress"].map((id) => ({ id })),
      transitions: [{ from: "backlog", to: "refined", gates: [] }],
      gates: {},
      oracle: { protected_paths: ["tests/acceptance/**"] },
    })}\n`,
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Epic\n---\n",
    ".sprint/stories/S-001.md": story(status),
  });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

describe("S-088 AC1 (round 1, security): messages that quote a name", () => {
  it(
    "move: a file among the exceptions that is not on the default branch",
    () => {
      const dir = project("backlog");
      write(dir, { [`.sprint/exceptions/${ODD}.txt`]: "x\n" });
      // Not a move of the workflow, so that the approved exceptions are read.
      const r = spl(["move", "S-001", "in_progress"], dir);
      expect(r.status, r.stdout).toBe(1);
      expect(`${r.stdout}${r.stderr}`).toContain(`#${WJ}#[e`);
      expectSafe(`${r.stdout}${r.stderr}`);
    },
    TIMEOUT,
  );

  it(
    "hook post-tool-use: every kind of format character in a locked file's name",
    () => {
      const dir = project("in_progress");
      const names = ["\u0600", "\u06dd", "\u{1d173}", "\u{e0001}\u{e0041}", "\u202e", "\u001b"];
      write(dir, Object.fromEntries(names.map((c, i) => [`tests/acceptance/n${i}${c}.ts`, "1\n"])));
      const event = { session_id: "s", transcript_path: join(dir, "t"), cwd: dir };
      const r = spl(["hook", "post-tool-use"], dir, JSON.stringify(event));
      expect(r.status, r.stderr).toBe(2);
      for (const i of names.keys()) expect(r.stderr).toContain(`tests/acceptance/n${i}`);
      expectSafe(r.stderr);
    },
    TIMEOUT,
  );
});
