// Stricter acceptance tests for S-088, written by the pull request's clean-context reviewer
// (ADR 0008). They assert only what AC1, AC2 and AC4 ask for: the exit status of an error that no
// command handles, also after a command has set its own; the test ids of a story's
// lists; the text of an approved exception; and a joiner between two letters in `bench prepare`.
//
// Every test runs the built CLI (`dist/cli.js`) in a temp folder.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  lchownSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const FIXTURE = resolve("tests/fixtures/locked/S-026");
const WJ = "\u2060";
const ROOT = process.getuid?.() === 0;

/** Text with characters that a message must not show, and how a message shows it. */
const ODD = "a\u001b[1mb\n::c\u2028d\u202ee::f##[g";
const SHOWN = `a?[1mb?:${WJ}:c?d?e:${WJ}:f#${WJ}#[g`;
/** Text that a message shows as it is. */
const PLAIN = "Zo\u00eb \u0645\u06cc\u200c\u062e a\u200db \u{1f680}";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", dir]); // `prepare` closes the folders of a replica
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "s088-strict-")));
  dirs.push(dir);
  return dir;
}

function write(dir: string, files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const env = (home: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: home,
  TMPDIR: home,
  NO_COLOR: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
});

const spl = (args: string[], options: object = {}) =>
  spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env(dirs[0] ?? temp()),
    ...options,
  });

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: env(cwd) });
  expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return r.stdout.trim();
}

function commit(dir: string, message: string, files: Record<string, string> = {}): string {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

const story = (status: string) =>
  `---\nid: S-001\ntitle: One\nepic: E1\nstatus: ${status}\nrisk: low\nsprint: 1\nscope:\n  include: ["src/**"]\n---\n\n## Acceptance criteria\n\n- **AC1.** Given a, When b, Then c.\n`;

/** A repository on main with one story, whose Definition of Done is `true`. */
function repository(status: string): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "base", {
    ".sprint/workflow.yaml": `${JSON.stringify({
      version: 1,
      states: ["backlog", "refined", "in_progress"].map((id) => ({ id })),
      transitions: [],
      gates: { dod_local: { commands: ["true"] } },
      oracle: { protected_paths: ["tests/acceptance/**"] },
    })}\n`,
    ".sprint/epics/E1.md": "---\nid: E1\ntitle: Epic\n---\n",
    ".sprint/stories/S-001.md": story(status),
  });
  return dir;
}

/** An approved exception of S-001 whose approver's name is ODD. */
const exception = (rule: string, about: object) =>
  `---\n${JSON.stringify({
    id: "X-001",
    story: "S-001",
    rule,
    case: about,
    approved_by: ODD,
    approved_on: "2026-01-02",
    approved_in: "https://example.com/1",
  }).replace(/[\u2028\u202e]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`)}\n---\n`;

describe("S-088 AC2: the exit status of an error that no command handles", () => {
  it("is 1 when the reader of a summary has gone, after the command has set its own", async () => {
    const args = [CLI, "bench", "summary", join(FIXTURE, "replica/results.jsonl")];
    expect(spl(args.slice(1)).status).toBe(0);
    const child = spawn(process.execPath, args, { env: env(temp()), stdio: "pipe" });
    child.stdout.destroy();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (c) => {
      stderr += c;
    });
    const status = await new Promise((done) => child.on("close", done));
    expect(stderr).toBe("✗ spl bench summary: write EPIPE\n");
    expect(status).toBe(1);
  });
});

describe("S-088 AC1: text that a passing check or a move quotes", () => {
  it("move: the approver of the exception that allows it", () => {
    const dir = repository("backlog");
    const about = { from: "backlog", to: "in_progress" };
    commit(dir, "x", { ".sprint/exceptions/X-001.md": exception("status_transition", about) });
    const r = spl(["move", "S-001", "in_progress", "-d", dir]);
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain(`approved by ${SHOWN} on 2026-01-02`);
  });

  it("check dod: the approver of the exception that covers a change", () => {
    const dir = repository("in_progress");
    git(dir, "checkout", "-q", "-b", "s-001-one");
    const file = "tests/acceptance/S-001.one.test.ts";
    commit(dir, "test(S-001): one", { [file]: "1\n" });
    const change = commit(dir, "feat(S-001): one", { [file]: "2\n" });
    git(dir, "checkout", "-q", "main");
    const about = { commit: change, files: [file] };
    commit(dir, "x", { ".sprint/exceptions/X-001.md": exception("oracle_lock", about) });
    git(dir, "checkout", "-q", "s-001-one");
    git(dir, "merge", "-q", "--no-edit", "main");
    const r = spl(["check", "dod", "S-001", "-d", dir]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const lines = r.stdout.split("\n").filter((l) => l.includes("approved by"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`X-001 (oracle_lock, approved by ${SHOWN} on 2026-01-02`);
    expect(r.stdout).not.toMatch(/^\s*::/m);
  });

  it("init: a folder in which it cannot make .sprint", () => {
    const dir = join(temp(), ODD);
    mkdirSync(dir);
    chmodSync(dir, 0o555);
    if (ROOT) {
      chmodSync(dirname(dir), 0o755);
      lchownSync(dir, 1001, 1001);
    }
    const r = spl(["init", "-d", dir], { cwd: "/", ...(ROOT ? { uid: 1001, gid: 1001 } : {}) });
    chmodSync(dir, 0o755);
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toMatch(/^Cannot create \.sprint in .*: EACCES: .*\n$/);
    expect(r.stderr).toContain(`/${SHOWN}: `);
  });
});

describe("S-088 AC1 and AC4: spl bench", () => {
  /** A benchmark whose `expected` block holds `list` as a story's list `name`. */
  function benchmark(name: string, list: string[]): string {
    const dir = join(temp(), "b");
    cpSync(join(FIXTURE, "valid"), dir, { recursive: true });
    const file = join(dir, "benchmark.yaml");
    const text = readFileSync(file, "utf8");
    const changed = text.replace(
      new RegExp(`^( {6}${name}: )\\[.*\\]$`, "m"),
      (_, key) => `${key}${JSON.stringify(list)}`,
    );
    expect(changed).not.toBe(text);
    writeFileSync(file, changed);
    return dir;
  }

  for (const name of ["visible", "holdout"])
    it(`check-reference: a test id of a story's ${name} list as written`, () => {
      const id = "suite::a::b";
      const r = spl(["bench", "check-reference", benchmark(name, [id, id])]);
      expect(r.status, r.stderr).toBe(1);
      expect(r.stderr).toContain(`test id ${id} is listed twice`);
    });

  it("prepare: a joiner between two letters stays", () => {
    const out = write(join(temp(), PLAIN), { x: "" });
    const args = ["--condition", "full", "--replica", "1", "--out", out];
    const r = spl(["bench", "prepare", benchmark("visible", ["a::b"]), ...args]);
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain(`/${PLAIN}`);
  });

  it("prepare: the folder of a replica that it prepared", () => {
    const root = write(temp(), { "bin/claude": "#!/bin/sh\necho '1.2.3 (Claude Code)'\n" });
    chmodSync(join(root, "bin/claude"), 0o755);
    for (const name of ["repo.bundle", "ledger"])
      cpSync(join(FIXTURE, "../S-027", name), join(root, name), { recursive: true });
    const out = join(root, "x::y##[z\u202e");
    const args = ["--condition", "baseline", "--replica", "1", "--out", out];
    const r = spl(["bench", "prepare", join(root, "ledger"), ...args], {
      env: { ...env(root), PATH: `${join(root, "bin")}:${process.env.PATH}` },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^Prepared .*\n$/);
    expect(r.stdout).toContain(`/x:${WJ}:y#${WJ}#[z?: baseline, replica 1`);
  });
});
