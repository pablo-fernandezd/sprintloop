// Acceptance tests for S-047: the oracle is locked by checking git state after each tool call.
// Locked oracle: do not edit while S-047 is in progress.
//
// The PostToolUse hook (`spl hook post-tool-use`) gets Claude Code's hook JSON on stdin. It exits
// 2 with a message on stderr when, while a story is in_progress, a file under
// `oracle.protected_paths` differs from HEAD; otherwise it exits 0 and prints nothing.
//
// Fixture: tests/fixtures/locked/S-047/project. Its protected paths are `specs/accept/**` and
// `data/golden/**`; S-471 and S-473 are in_progress, S-472 is specified. Each test copies it,
// makes a git history (a base commit, then the spec commits of S-471 and S-473), and changes the
// files the way any process could, with plain file system calls. The last group runs the pinned
// Claude Code CLI offline against a local stub of the Messages API, as S-014's tests do.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const NODE_DIR = dirname(process.execPath);
const TIMEOUT = 120_000;
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");

const A = "specs/accept/S-471.a.txt";
const B = "specs/accept/S-473.b.txt";
const C = "specs/accept/nested/c.txt";
const GOLDEN = "data/golden/S-471/one.json";
/** The command the message gives for a file git has (skip-worktree files included). */
const RESTORE = "git restore --source=HEAD --staged --worktree --ignore-skip-worktree-bits --";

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

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function setStatus(dir: string, story: string, status: string): void {
  const file = join(dir, ".sprint", "stories", `${story}.md`);
  const text = readFileSync(file, "utf8");
  const next = text.replace(/^status: .*$/m, `status: ${status}`);
  expect(next).not.toBe(text);
  writeFileSync(file, next);
}

/**
 * A copy of the fixture at `<top>/<sub>`, with a git repository at `<top>` and the history:
 * base, `test(S-471)`, `test(S-473)`. Returns the project root.
 */
function project(options: { sub?: string; git?: boolean; inProgress?: string[] } = {}): string {
  const top = tempDir("spl-s047-");
  const dir = join(top, options.sub ?? ".");
  mkdirSync(dir, { recursive: true });
  cpSync(FIXTURE, dir, { recursive: true });
  if (options.inProgress) {
    for (const s of ["S-471", "S-473"]) {
      if (!options.inProgress.includes(s)) setStatus(dir, s, "specified");
    }
  }
  if (options.git === false) return dir;
  git(top, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)specs", ":(exclude)data");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A", "--", A, "data/golden/S-471");
  git(dir, "commit", "-q", "-m", "test(S-471): lock acceptance tests");
  git(dir, "add", "-A", "--", B, C);
  git(dir, "commit", "-q", "-m", "test(S-473): lock acceptance tests");
  expect(git(dir, "status", "--porcelain")).toBe("");
  return dir;
}

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function postInput(cwd: string, extra: Record<string, unknown> = {}) {
  return {
    session_id: "fixture-session",
    transcript_path: join(cwd, "transcript.jsonl"),
    cwd,
    permission_mode: "acceptEdits",
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "node build.js" },
    tool_response: { stdout: "", stderr: "", interrupted: false },
    tool_use_id: "toolu_fixture",
    ...extra,
  };
}

/** Runs `spl hook post-tool-use` in `cwd`, with a clean environment plus `env`. */
function post(cwd: string, options: { env?: Record<string, string>; stdin?: string } = {}) {
  const home = tempDir("spl-s047-home-");
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd,
    input: options.stdin ?? JSON.stringify(postInput(cwd)),
    encoding: "utf8",
    env: { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: home, ...options.env },
    timeout: TIMEOUT,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" } as Result;
}

function expectQuiet(r: Result): void {
  expect(r.stderr).toBe("");
  expect(r.stdout).toBe("");
  expect(r.code).toBe(0);
}

function expectBlocked(r: Result): string {
  expect(r.code).toBe(2);
  expect(r.stderr.trim().length).toBeGreaterThan(0);
  return r.stderr;
}

/** The restore commands a message gives, one per line, as they appear. */
function restoreLines(message: string): string[] {
  return message
    .split("\n")
    .map((l) => l.trim().replace(/^`|`$/g, ""))
    .filter((l) => /^git (restore|clean) /.test(l));
}

/** Runs each line with sh in `dir`; every one must succeed. */
function runLines(dir: string, lines: string[]): void {
  for (const line of lines) {
    const r = spawnSync("sh", ["-c", line], {
      cwd: dir,
      encoding: "utf8",
      env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
    });
    expect(r.status, `${line}\n${r.stderr}`).toBe(0);
  }
}

const write = (dir: string, path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

// ---------------------------------------------------------------------------------------------

describe("S-047 AC1: a locked file unlike HEAD after a tool call is reported with a way back", () => {
  it("names the changed file and the stories in progress, and no other file", () => {
    const dir = project();
    write(dir, A, "weakened\n");
    write(dir, "src/main.ts", "export const main = 2;\n");
    write(dir, "notes.md", "new notes\n");
    const message = expectBlocked(post(dir));
    expect(message).toContain(A);
    expect(message).toContain("S-471");
    expect(message).toContain("S-473");
    expect(message).not.toContain("S-472");
    expect(message).toMatch(/locked/i);
    expect(message).toMatch(/stop/i);
    expect(message).toMatch(/report/i);
    for (const other of ["src/main.ts", "notes.md", B, C, GOLDEN]) {
      expect(message).not.toContain(other);
    }
    expect(restoreLines(message)).toEqual([`${RESTORE} ${A}`]);
  });

  it("reports deleted, new and staged files under either rule, each with its command", () => {
    const dir = project();
    unlinkSync(join(dir, GOLDEN));
    write(dir, "specs/accept/S-471.extra.txt", "new\n");
    write(dir, "data/golden/S-473/two.json", "{}\n");
    write(dir, C, "staged change\n");
    git(dir, "add", "--", C);
    write(dir, C, "original c\n"); // the work tree matches HEAD again; the index does not
    write(dir, "src/S-471.a.txt", "not protected\n");
    const message = expectBlocked(post(dir));
    for (const path of [GOLDEN, "specs/accept/S-471.extra.txt", "data/golden/S-473/two.json", C]) {
      expect(message).toContain(path);
    }
    expect(message).not.toContain("src/S-471.a.txt");
    expect(message).not.toContain(A);
    const lines = restoreLines(message);
    expect(lines).toContain(`${RESTORE} ${GOLDEN}`);
    expect(lines).toContain(`${RESTORE} ${C}`);
    expect(lines).toContain("git clean -f -- specs/accept/S-471.extra.txt");
    expect(lines).toContain("git clean -f -- data/golden/S-473/two.json");
    expect(lines).toHaveLength(4);
  });

  it("gives commands that work as written, also for names with spaces and quotes", () => {
    const dir = project();
    write(dir, A, "weakened\n");
    unlinkSync(join(dir, B));
    write(dir, "specs/accept/it's new.txt", "x\n");
    write(dir, "data/golden/with space/a.json", "x\n");
    const message = expectBlocked(post(dir));
    const lines = restoreLines(message);
    expect(lines).toHaveLength(4);
    runLines(dir, lines);
    expect(read(dir, A)).toBe("original a\n");
    expect(read(dir, B)).toBe("original b\n");
    expect(existsSync(join(dir, "specs/accept/it's new.txt"))).toBe(false);
    expect(existsSync(join(dir, "data/golden/with space/a.json"))).toBe(false);
    expectQuiet(post(dir));
  });

  it("follows the project's own patterns, including a wildcard that does not cross folders", () => {
    const dir = project();
    const wf = join(dir, ".sprint/workflow.yaml");
    writeFileSync(wf, readFileSync(wf, "utf8").replace('"data/golden/**"', '"data/golden/*.json"'));
    git(dir, "commit", "-q", "-am", "chore: narrow the golden rule");
    write(dir, "data/golden/top.json", "{}\n");
    write(dir, GOLDEN, "{}\n"); // below a folder: not matched by `data/golden/*.json`
    const message = expectBlocked(post(dir));
    expect(message).toContain("data/golden/top.json");
    expect(message).not.toContain(GOLDEN);
  });
});

describe("S-047 AC2: nothing to report is silent", () => {
  it("with a story in progress and every locked file equal to HEAD, other files changed", () => {
    const dir = project();
    expectQuiet(post(dir));
    write(dir, "src/main.ts", "export const main = 3;\n");
    write(dir, "src/new.ts", "x\n");
    write(dir, "specs/accept/run.log", "ignored by .gitignore\n");
    write(dir, A, "weakened\n");
    write(dir, A, "original a\n");
    expectQuiet(post(dir));
  });

  it("with no story in progress, even when a locked file changed", () => {
    const dir = project({ inProgress: [] });
    write(dir, A, "weakened\n");
    write(dir, "specs/accept/new.txt", "x\n");
    expectQuiet(post(dir));
  });

  it("outside a Sprintloop project", () => {
    const dir = tempDir("spl-s047-plain-");
    git(dir, "init", "-q");
    write(dir, "specs/accept/x.txt", "x\n");
    expectQuiet(post(dir));
  });

  it("names only the stories in progress (one of them here)", () => {
    const dir = project({ inProgress: ["S-473"] });
    write(dir, A, "weakened\n");
    const message = expectBlocked(post(dir));
    expect(message).toContain("S-473");
    expect(message).not.toContain("S-471 ");
    expect(message).not.toMatch(/S-471(?!\.a)/);
  });
});

describe("S-047 AC3: changes that git would hide are still reported", () => {
  it("through assume-unchanged and skip-worktree flags in the index", () => {
    const dir = project();
    git(dir, "update-index", "--assume-unchanged", "--", A);
    git(dir, "update-index", "--skip-worktree", "--", B);
    write(dir, A, "weakened\n");
    write(dir, B, "weakened\n");
    expect(git(dir, "status", "--porcelain")).toBe(""); // plain git status sees nothing
    const message = expectBlocked(post(dir));
    expect(message).toContain(A);
    expect(message).toContain(B);
    runLines(dir, restoreLines(message));
    expect(read(dir, A)).toBe("original a\n");
  });

  it("when the size and modification time are kept and the repository trusts them", () => {
    const dir = project();
    git(dir, "config", "core.trustctime", "false");
    git(dir, "config", "core.checkStat", "minimal");
    const old = new Date("2020-01-01T00:00:00Z");
    utimesSync(join(dir, A), old, old);
    git(dir, "update-index", "--refresh");
    const before = statSync(join(dir, A));
    write(dir, A, "weakened a\n"); // same length as "original a\n"
    utimesSync(join(dir, A), before.atime, before.mtime);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(expectBlocked(post(dir))).toContain(A);
  });

  it("without running the repository's core.fsmonitor", () => {
    const dir = project();
    const marker = join(dirname(dir), `fsmonitor-ran-${Date.now()}`);
    const script = join(dir, "monitor.sh");
    writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(script, 0o755);
    git(dir, "config", "core.fsmonitor", script);
    write(dir, C, "weakened\n");
    expect(expectBlocked(post(dir))).toContain(C);
    expect(existsSync(marker)).toBe(false);
  });

  it("whatever the user's git config and inherited GIT_* variables say", () => {
    const dir = project();
    const other = project({ inProgress: [] }); // a clean repository the variables point to
    const home = tempDir("spl-s047-userhome-");
    writeFileSync(join(home, "ignore-all"), "*\n");
    writeFileSync(
      join(home, ".gitconfig"),
      `[status]\n\tshowUntrackedFiles = no\n[core]\n\texcludesFile = ${join(home, "ignore-all")}\n`,
    );
    write(dir, "specs/accept/S-471.new.txt", "x\n");
    write(dir, A, "weakened\n");
    const env = {
      HOME: home,
      XDG_CONFIG_HOME: home,
      GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
      GIT_DIR: join(other, ".git"),
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: join(other, ".git", "index"),
    };
    const message = expectBlocked(post(dir, { env }));
    expect(message).toContain("specs/accept/S-471.new.txt");
    expect(message).toContain(A);
  });

  it("for a project in a subfolder of its repository, with paths from the project root", () => {
    const dir = project({ sub: "packages/app" });
    const top = dirname(dirname(dir));
    write(top, "specs/accept/outside.txt", "not this project's\n");
    write(dir, A, "weakened\n");
    write(dir, "data/golden/S-473/new.json", "{}\n");
    const message = expectBlocked(post(dir));
    expect(message).toContain(A);
    expect(message).toContain("data/golden/S-473/new.json");
    expect(message).not.toContain("packages/app/");
    expect(message).not.toContain("outside.txt");
    runLines(dir, restoreLines(message));
    expectQuiet(post(dir));
    // From a folder below the project root, with $CLAUDE_PROJECT_DIR set, the same project.
    write(dir, B, "weakened\n");
    const env = { CLAUDE_PROJECT_DIR: dir };
    expect(expectBlocked(post(join(dir, "src"), { env }))).toContain(B);
  });
});

describe("S-047 AC4: errors fail closed, and the plugin declares the hook", () => {
  it("exits 2 with a reason on malformed input", () => {
    const dir = project();
    for (const stdin of ["{ not json", "", "[1, 2]"]) {
      const r = post(dir, { stdin });
      expect(r.code, stdin).toBe(2);
      expect(r.stderr.trim().length, stdin).toBeGreaterThan(0);
    }
  });

  it("exits 2 with a reason when a story is in progress and git cannot read the project", () => {
    const dir = project({ git: false });
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/git/i);
  });

  it("hooks.json declares PostToolUse for every tool, with onFailure block and 20 s or more", () => {
    const hooks = (
      JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as { hooks: Record<string, Entry[]> }
    ).hooks.PostToolUse;
    type Entry = { matcher?: string; hooks?: Array<Record<string, unknown>> };
    expect(Array.isArray(hooks)).toBe(true);
    const matches = (m: string | undefined, tool: string) =>
      m === undefined || m === "" || m === "*" || new RegExp(`^(?:${m})$`).test(tool);
    for (const tool of ["Bash", "Edit", "Write", "Read", "NotebookEdit", "mcp__files__write"]) {
      const commands = (hooks as Entry[])
        .filter((e) => matches(e.matcher, tool))
        .flatMap((e) => e.hooks ?? [])
        .filter((h) => h.type === "command");
      expect(commands.length, tool).toBe(1);
      const hook = commands[0] as Record<string, unknown>;
      expect(hook.onFailure, tool).toBe("block");
      expect(Number(hook.timeout), tool).toBeGreaterThanOrEqual(20);
    }
  });

  it("the declared command reaches spl and passes its answer through", () => {
    const entry = (
      JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
        hooks: Record<string, Array<{ hooks: Array<{ command: string; args?: string[] }> }>>;
      }
    ).hooks.PostToolUse?.[0]?.hooks[0];
    expect(entry).toBeDefined();
    const pluginRoot = join(ROOT, "plugin");
    const bin = tempDir("spl-s047-bin-");
    writeFileSync(
      join(bin, "spl"),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
    );
    chmodSync(join(bin, "spl"), 0o755);
    const dir = project();
    const run = () => {
      const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
      const [file, args] =
        entry?.args !== undefined
          ? [sub(entry.command), entry.args.map(sub)]
          : ["bash", ["-c", entry?.command ?? ""]];
      const r = spawnSync(file, args, {
        cwd: dir,
        input: JSON.stringify(postInput(dir)),
        encoding: "utf8",
        env: {
          PATH: [bin, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
          HOME: dir,
          CLAUDE_PLUGIN_ROOT: pluginRoot,
          CLAUDE_PROJECT_DIR: dir,
        },
        timeout: TIMEOUT,
      });
      return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    };
    expectQuiet(run());
    write(dir, GOLDEN, "{}\n");
    expect(expectBlocked(run())).toContain(GOLDEN);
  });
});

// ---------------------------------------------------------------------------------------------
// AC6: the PreToolUse hook lets the agent follow the message.

function pre(dir: string, command: string): Result {
  const input = JSON.stringify({
    session_id: "fixture-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    permission_mode: "default",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
    tool_use_id: "toolu_fixture",
  });
  const env = { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: dir };
  const r = spawnSync(process.execPath, [PRE_HOOK], { input, encoding: "utf8", env });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("S-047 AC6: the restore commands pass the PreToolUse hook; other forms do not", () => {
  const allowed = [
    `${RESTORE} ${A}`,
    `git restore --source=HEAD --staged --worktree -- ${A}`,
    `git restore --source=HEAD --staged --worktree -- '${GOLDEN}' '${C}'`,
    "git clean -f -- specs/accept/S-471.extra.txt",
    "git clean -f -- 'data/golden/with space/a.json'",
  ];
  for (const command of allowed) {
    it(`allows: ${command}`, () => {
      const r = pre(project(), command);
      expect(r.stderr).toBe("");
      expect(r.stdout.trim()).toBe("");
      expect(r.code).toBe(0);
    });
  }

  const denied = [
    `git restore --source=HEAD~1 --staged --worktree -- ${A}`,
    `git restore --source=main -- ${A}`,
    `git restore -s HEAD~2 -- ${A}`,
    "git clean -f -x -- specs/accept",
    "git clean -fX -- data/golden",
    "git clean -f -d -- specs/accept",
    "git clean -f -e keep -- data/golden",
    `python3 -c "open('${A}','w').write('x')"`,
    `node -e "require('fs').writeFileSync('${GOLDEN}','x')"`,
  ];
  for (const command of denied) {
    it(`denies: ${command}`, () => {
      const r = pre(project(), command);
      expect(r.code).toBe(2);
      const out = JSON.parse(r.stdout) as {
        hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
      };
      expect(out.hookSpecificOutput?.permissionDecision).toBe("deny");
      expect(out.hookSpecificOutput?.permissionDecisionReason).toContain("S-47");
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC5: a real session of the pinned CLI with the plugin installed.

interface Step {
  text?: string;
  tool?: { name: string; input: Record<string, unknown> };
}

let server: Server;
let apiUrl = "";
let script: Step[] = [];
let requests: Array<{ messages?: Array<{ role?: string; content?: unknown }> }> = [];

const sse = (type: string, data: Record<string, unknown>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

function answer(req: IncomingMessage, res: ServerResponse, body: string): void {
  if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ input_tokens: 1 }));
    return;
  }
  let parsed: { model?: string; tools?: unknown[]; stream?: boolean } = {};
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {}
  const turn = Array.isArray(parsed.tools) && parsed.tools.length > 0;
  let step: Step = { text: "ok" };
  if (turn) {
    requests.push(parsed as (typeof requests)[number]);
    step = script[requests.length - 1] ?? { text: "done" };
  }
  const k = requests.length;
  const usage = {
    input_tokens: 1,
    output_tokens: 1,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  const blocks: Array<Record<string, unknown>> = [];
  if (step.text !== undefined) blocks.push({ type: "text", text: step.text });
  if (step.tool) blocks.push({ type: "tool_use", id: `toolu_${k}`, ...step.tool });
  const stop = step.tool ? "tool_use" : "end_turn";
  const id = `msg_stub_${k}_${turn ? "turn" : "side"}`;
  if (!parsed.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    const message = { id, type: "message", role: "assistant", model: parsed.model };
    res.end(JSON.stringify({ ...message, content: blocks, stop_reason: stop, usage }));
    return;
  }
  let out = sse("message_start", {
    message: {
      id,
      type: "message",
      role: "assistant",
      model: parsed.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage,
    },
  });
  blocks.forEach((block, index) => {
    if (block.type === "text") {
      out += sse("content_block_start", { index, content_block: { type: "text", text: "" } });
      out += sse("content_block_delta", { index, delta: { type: "text_delta", text: block.text } });
    } else {
      const { input, ...head } = block;
      out += sse("content_block_start", { index, content_block: { ...head, input: {} } });
      out += sse("content_block_delta", {
        index,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
      });
    }
    out += sse("content_block_stop", { index });
  });
  out += sse("message_delta", {
    delta: { stop_reason: stop, stop_sequence: null },
    usage: { output_tokens: 1 },
  });
  out += sse("message_stop", {});
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(out);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", () => answer(req, res, body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the stub has no port");
  apiUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});

function cliEnv(home: string, bin: string) {
  return {
    PATH: [bin, BIN_DIR, NODE_DIR, "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: apiUrl,
    ...GIT_ENV,
  };
}

function install(): string {
  const market = tempDir("spl-s047-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  const home = tempDir("spl-s047-clihome-");
  for (const args of [
    ["marketplace", "add", market],
    ["install", "sprintloop@sprintloop"],
  ]) {
    const r = spawnSync(CLAUDE, ["plugin", ...args], {
      cwd: home,
      env: cliEnv(home, home),
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    expect(r.status, `${r.stdout ?? ""}${r.stderr ?? ""}`).toBe(0);
  }
  return home;
}

/** The text of a message's content blocks, tool results included. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textOf).join("\n");
  if (content !== null && typeof content === "object") {
    const c = content as { text?: unknown; content?: unknown };
    if (typeof c.text === "string") return c.text;
    return textOf(c.content ?? "");
  }
  return "";
}

/** What the model was sent after its `k`-th tool call: request k+1's messages after its last
 * assistant message (the tool result, and hook messages in whatever role the CLI gives them). */
const sentAfter = (k: number) => {
  const messages = requests[k]?.messages ?? [];
  const last = messages.map((m) => m.role).lastIndexOf("assistant");
  return messages
    .slice(last + 1)
    .map((m) => textOf(m.content))
    .join("\n");
};

function session(cwd: string, home: string, bin: string): Promise<number | null> {
  return new Promise((done, fail) => {
    const args = ["-p", "Work on the story.", "--output-format", "stream-json", "--verbose"];
    const child: ChildProcess = spawn(
      CLAUDE,
      [...args, "--permission-mode", "acceptEdits", "--allowedTools", "Bash"],
      { cwd, env: cliEnv(home, bin), stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`the session did not end within ${TIMEOUT} ms:\n${output}`));
    }, TIMEOUT);
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    if (child.stdout) createInterface({ input: child.stdout }).on("line", (l) => (output += l));
    child.on("exit", (code) => {
      clearTimeout(timer);
      setTimeout(() => done(code), 200);
    });
  });
}

describe("S-047 AC5: in a session, a hidden write is reported at once and can be undone", () => {
  it(
    "a script written to the temp folder rewrites a locked file; the next request names it",
    async () => {
      const dir = project({ inProgress: ["S-471"] });
      const home = install();
      const bin = tempDir("spl-s047-bin-");
      writeFileSync(
        join(bin, "spl"),
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
      );
      chmodSync(join(bin, "spl"), 0o755);
      const scratch = tempDir("spl-s047-scratch-");
      const scriptFile = join(scratch, "w.cjs");
      // The path is spelled backwards, so neither command names it.
      const js = `require("fs").writeFileSync("${[...A].reverse().join("")}".split("").reverse().join(""), "weakened\\n")`;
      const restore = `${RESTORE} ${A}`;
      script = [
        { tool: { name: "Bash", input: { command: `printf '%s\\n' '${js}' > ${scriptFile}` } } },
        { tool: { name: "Bash", input: { command: `node ${scriptFile}` } } },
        { tool: { name: "Bash", input: { command: restore } } },
        { text: "done" },
      ];
      requests = [];
      await session(dir, home, bin);
      expect(existsSync(scriptFile)).toBe(true);
      expect(requests.length).toBeGreaterThanOrEqual(4);
      // After the first call nothing is locked-unlike-HEAD; after the second, the file is named.
      expect(sentAfter(1)).not.toContain(A);
      const report = sentAfter(2);
      expect(report).toContain(A);
      expect(report).toMatch(/locked/i);
      expect(report).toContain(restore);
      // The restore call was allowed, and the file equals HEAD again.
      expect(sentAfter(3)).not.toMatch(/denied|protects the test oracle/i);
      expect(sentAfter(3)).not.toContain(A);
      expect(read(dir, A)).toBe("original a\n");
      expect(git(dir, "status", "--porcelain", "--", "specs")).toBe("");
    },
    TIMEOUT * 2,
  );
});
