// Strict acceptance tests for S-014, round 2, written by the pull request's clean-context reviewer
// under ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC3
// already requires ("each session end appends one ledger line"), for a mutant that the locked
// S-014.hooks.test.ts and S-014.hooks-strict.test.ts let through:
//   - the SessionEnd hook records nothing when a story file of the project cannot be read (one
//     story file with a typo in its front matter silently drops every session from the ledger).
// The story the line names is not asserted: with a story file that cannot be read, which story
// is in progress is not known. The hook is run as plugin/hooks/hooks.json declares it, on a copy
// of the locked S-014 fixture project, with a small synthetic transcript.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const PROJECT = join(ROOT, "tests/fixtures/locked/S-014/project");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");

const GIT_ENV = {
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

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): void {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function setStatus(dir: string, story: string, status: string): void {
  const file = join(dir, ".sprint", "stories", `${story}.md`);
  const text = readFileSync(file, "utf8");
  const next = text.replace(/^status: .*$/m, `status: ${status}`);
  expect(next).not.toBe(text);
  writeFileSync(file, next);
}

/** The locked fixture project, with S-301 in progress and spl on PATH. */
function project(): { dir: string; path: string[] } {
  const dir = tempDir("spl-s014-strict2-proj-");
  cpSync(PROJECT, dir, { recursive: true });
  setStatus(dir, "S-301", "in_progress");
  const bin = tempDir("spl-s014-strict2-bin-");
  const spl = join(bin, "spl");
  mkdirSync(dirname(spl), { recursive: true });
  writeFileSync(
    spl,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
  );
  chmodSync(spl, 0o755);
  writeFileSync(join(dir, ".gitignore"), "run.log\nnode_modules\ndist\n");
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A", "--", "tests");
  git(dir, "commit", "-q", "-m", "test(S-301): lock acceptance tests");
  return { dir, path: [bin] };
}

interface HookCommand {
  type?: string;
  command?: string;
  args?: string[];
}

function runSessionEnd(projectDir: string, path: string[], stdin: string) {
  const parsed = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, Array<{ hooks?: HookCommand[] }>>;
  };
  const hooks = (parsed.hooks.SessionEnd ?? [])
    .flatMap((e) => e.hooks ?? [])
    .filter((h) => h.type === "command");
  expect(hooks.length, "SessionEnd command hooks").toBe(1);
  const hook = hooks[0] as HookCommand;
  const pluginRoot = join(ROOT, "plugin");
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const [file, args] =
    hook.args !== undefined
      ? [sub(hook.command ?? ""), hook.args.map(sub)]
      : ["bash", ["-c", hook.command ?? ""]];
  return spawnSync(file, args, {
    cwd: projectDir,
    env: {
      PATH: [...path, "/usr/bin", "/bin"].join(delimiter),
      HOME: projectDir,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: projectDir,
      ...GIT_ENV,
    },
    input: stdin,
    encoding: "utf8",
    timeout: 60_000,
  });
}

/** A small synthetic main transcript: one user line and one assistant message with usage. */
function transcript(): string {
  const dir = tempDir("spl-s014-strict2-transcript-");
  const file = join(dir, "3c1d9e2f-7a4b-4e8c-9d10-5b6a7c8d9e0f.jsonl");
  const now = Date.now();
  const lines = [
    { type: "user", timestamp: new Date(now - 120_000).toISOString() },
    {
      type: "assistant",
      timestamp: new Date(now - 60_000).toISOString(),
      message: { id: "msg_strict2", usage: { input_tokens: 5, output_tokens: 3 } },
    },
  ];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}

describe("S-014 AC3 (strict, round 2): a story file that cannot be read does not drop the session", () => {
  for (const [what, story] of [
    ["another story's file", "S-302"],
    ["the file of the story in progress", "S-301"],
  ] as const) {
    it(`appends one line when ${what} cannot be read`, () => {
      const p = project();
      const file = join(p.dir, ".sprint", "stories", `${story}.md`);
      // A typo in the front matter: the file no longer parses.
      writeFileSync(file, readFileSync(file, "utf8").replace(/^id: .*$/m, `id: [${story}`));
      const ledger = join(p.dir, ".sprint", "ledger.jsonl");
      expect(existsSync(ledger)).toBe(false);
      const stdin = JSON.stringify({
        session_id: "strict2-broken-story",
        transcript_path: transcript(),
        cwd: p.dir,
        hook_event_name: "SessionEnd",
        reason: "other",
      });
      const r = runSessionEnd(p.dir, p.path, stdin);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(ledger), r.stderr).toBe(true);
      const lines = readFileSync(ledger, "utf8").split("\n").filter(Boolean);
      expect(lines).toHaveLength(1);
      const line = JSON.parse(lines[0] as string) as Record<string, unknown>;
      expect(line.session_id).toBe("strict2-broken-story");
      expect(line.duration_s).toBeTypeOf("number");
      expect(line.tokens).toMatchObject({ input: 5, output: 3 });
    });
  }
});
