// Strict acceptance tests for S-014, written by the pull request's clean-context reviewer under
// ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). They assert only what AC1 to
// AC3 and the story's fail-closed rules already require, for mutants the locked
// S-014.hooks.test.ts let through:
//   - the launcher exits 0 when spl dies of a signal other than SIGKILL (SIGTERM, SIGINT...);
//   - the launcher runs any dist/cli.js, without checking that the project is Sprintloop;
//   - the Stop hook checks only the first story in progress;
//   - the Stop hook fails open (0) on malformed stdin or on an unreadable story file;
//   - the Stop hook returns 0 when stop_hook_active is true (the locked case for it cannot reach
//     Node, so this one runs it with Node on PATH);
//   - the launcher does not walk up from a session started below the project root, so a project
//     that provides spl as node_modules/.bin/spl records no ledger line;
//   - the ledger's duration counts from the transcript's last timestamp instead of its first;
//   - the ledger ignores subagent transcripts that Claude Code 2.1.331 writes below
//     <session>/subagents/ in a folder (a Workflow run's agents: subagents/workflows/<run>/).
// Hooks are run as plugin/hooks/hooks.json declares them, and sessions run the pinned Claude Code
// CLI against a local stub of the Messages API, as in the locked file. No request leaves the
// machine. Transcripts here are small synthetic files in the 2.1.331 layout.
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
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const CLI = join(ROOT, "dist", "cli.js");
const PROJECT = join(ROOT, "tests/fixtures/locked/S-014/project");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const NODE_DIR = dirname(process.execPath);
const TIMEOUT = 120_000;
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
const ALPHA = "tests/acceptance/S-301.alpha.txt";
const BETA = "tests/acceptance/S-302.beta.txt";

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

function tempDir(prefix: string, parent = tmpdir()): string {
  const dir = realpathSync(mkdtempSync(join(parent, prefix)));
  dirs.push(dir);
  return dir;
}

// ---------------------------------------------------------------------------------------------
// The stub of the Messages API (as in the locked file): each model turn gets the next step.

interface Step {
  text?: string;
  tool?: { name: string; input: Record<string, unknown> };
}

let server: Server;
let apiUrl = "";
let script: Step[] = [];
let turns = 0;

function sse(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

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
    turns += 1;
    step = script[turns - 1] ?? { text: "done" };
  }
  const usage = {
    input_tokens: turn ? 10 : 0,
    output_tokens: turn ? 2 : 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  const id = `msg_strict_${turns}_${turn ? "turn" : "side"}_${Math.random().toString(36).slice(2)}`;
  const blocks: Array<Record<string, unknown>> = [];
  if (step.text !== undefined) blocks.push({ type: "text", text: step.text });
  if (step.tool) blocks.push({ type: "tool_use", id: `toolu_${turns}`, ...step.tool });
  const stop = step.tool ? "tool_use" : "end_turn";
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
      usage: { ...usage, output_tokens: 1 },
    },
  });
  blocks.forEach((block, index) => {
    if (block.type === "text") {
      out += sse("content_block_start", { index, content_block: { type: "text", text: "" } });
      out += sse("content_block_delta", {
        index,
        delta: { type: "text_delta", text: block.text },
      });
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
    usage: { output_tokens: usage.output_tokens },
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

// ---------------------------------------------------------------------------------------------
// The fixture project (the locked S-014 project, copied), the ways spl is provided, the plugin.

type Provider = "path" | "devDependency" | "none";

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

function setCommands(dir: string, commands: string[]): void {
  const file = join(dir, ".sprint", "workflow.yaml");
  const text = readFileSync(file, "utf8");
  const list = commands.map((c) => `      - ${JSON.stringify(c)}`).join("\n");
  const next = text.replace(/ {4}commands:\n(?: {6}- .*\n)+/, `    commands:\n${list}\n`);
  expect(next).not.toBe(text);
  writeFileSync(file, next);
}

function writeSpl(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
  );
  chmodSync(file, 0o755);
}

interface Project {
  dir: string;
  path: string[];
}

function project(
  options: {
    inProgress?: string[];
    commands?: string[];
    provider?: Provider;
    parent?: string;
  } = {},
): Project {
  const { inProgress = ["S-301"], commands = ["node tools/step.mjs amber 0"] } = options;
  const provider = options.provider ?? "path";
  const dir = tempDir("spl-s014-strict-proj-", options.parent);
  cpSync(PROJECT, dir, { recursive: true });
  for (const story of inProgress) setStatus(dir, story, "in_progress");
  setCommands(dir, commands);
  const path: string[] = [];
  if (provider === "path") {
    const bin = tempDir("spl-s014-strict-bin-");
    writeSpl(join(bin, "spl"));
    path.push(bin);
  } else if (provider === "devDependency") {
    writeSpl(join(dir, "node_modules", ".bin", "spl"));
  }
  writeFileSync(join(dir, ".gitignore"), "run.log\nnode_modules\ndist\n");
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A", "--", ALPHA, "tests/fixtures/locked/S-301");
  git(dir, "commit", "-q", "-m", "test(S-301): lock acceptance tests");
  git(dir, "add", "-A", "--", BETA);
  git(dir, "commit", "-q", "-m", "test(S-302): lock acceptance tests");
  return { dir, path };
}

function cliEnv(home: string, path: string[], extra: Record<string, string> = {}) {
  return {
    PATH: [...path, BIN_DIR, NODE_DIR, "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: apiUrl,
    ...GIT_ENV,
    ...extra,
  };
}

function install(): string {
  const market = tempDir("spl-s014-strict-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  const home = tempDir("spl-s014-strict-home-");
  for (const args of [
    ["marketplace", "add", market],
    ["install", "sprintloop@sprintloop"],
  ]) {
    const r = spawnSync(CLAUDE, ["plugin", ...args], {
      cwd: home,
      env: cliEnv(home, []),
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    expect(r.status, `${r.stdout ?? ""}${r.stderr ?? ""}`).toBe(0);
  }
  return home;
}

interface Session {
  code: number | null;
  sessionId: string;
  output: string;
}

function session(options: { home: string; cwd: string; path: string[]; steps: Step[] }) {
  script = options.steps;
  turns = 0;
  return new Promise<Session>((done, fail) => {
    const args = ["-p", "Work on the story.", "--output-format", "stream-json", "--verbose"];
    const child: ChildProcess = spawn(
      CLAUDE,
      [...args, "--permission-mode", "acceptEdits", "--allowedTools", "Bash"],
      {
        cwd: options.cwd,
        env: cliEnv(options.home, options.path),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    let sessionId = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`the session did not end within ${TIMEOUT} ms:\n${output}`));
    }, TIMEOUT);
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    if (!child.stdout) throw new Error("no stdout");
    createInterface({ input: child.stdout }).on("line", (line) => {
      output += `${line}\n`;
      try {
        const msg = JSON.parse(line) as { type?: unknown; subtype?: unknown; session_id?: unknown };
        if (msg.type === "system" && msg.subtype === "init" && typeof msg.session_id === "string") {
          sessionId = msg.session_id;
        }
      } catch {}
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      setTimeout(() => done({ code, sessionId, output }), 200);
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Running one hook of plugin/hooks/hooks.json directly, as Claude Code would.

interface HookCommand {
  type?: string;
  command?: string;
  args?: string[];
}

function hookFor(event: string): HookCommand {
  const parsed = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, Array<{ hooks?: HookCommand[] }>>;
  };
  const hooks = (parsed.hooks[event] ?? [])
    .flatMap((e) => e.hooks ?? [])
    .filter((h) => h.type === "command");
  expect(hooks.length, `${event} command hooks`).toBe(1);
  return hooks[0] as HookCommand;
}

interface Direct {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runHook(
  event: string,
  input: string,
  options: { projectDir: string; path: string[]; cwd?: string },
): Direct {
  const hook = hookFor(event);
  const pluginRoot = join(ROOT, "plugin");
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const [file, args] =
    hook.args !== undefined
      ? [sub(hook.command ?? ""), hook.args.map(sub)]
      : ["bash", ["-c", hook.command ?? ""]];
  const r = spawnSync(file, args, {
    cwd: options.cwd ?? options.projectDir,
    env: {
      PATH: [...options.path, "/usr/bin", "/bin"].join(delimiter),
      HOME: options.projectDir,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: options.projectDir,
      ...GIT_ENV,
    },
    input,
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function input(event: string, dir: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: "strict-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    hook_event_name: event,
    ...extra,
  });
}

const preInput = (dir: string) =>
  input("PreToolUse", dir, {
    tool_name: "Write",
    tool_input: { file_path: join(dir, ALPHA), content: "weakened\n" },
    tool_use_id: "toolu_strict",
  });

const stopInput = (dir: string, active = false) =>
  input("Stop", dir, { stop_hook_active: active, last_assistant_message: "done" });

function fakeSpl(body: string): string {
  const bin = tempDir("spl-s014-strict-fake-");
  writeFileSync(join(bin, "spl"), body);
  chmodSync(join(bin, "spl"), 0o755);
  return bin;
}

function ranLog(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

// ---------------------------------------------------------------------------------------------

describe("S-014 fail closed (strict): every way spl can die denies the tool call and blocks the stop", () => {
  const deaths: Array<[string, string]> = [
    ["is killed by SIGTERM", "kill -TERM $$"],
    ["is killed by SIGINT", "kill -INT $$"],
    ["is killed by SIGHUP", "kill -HUP $$"],
    ["is killed by SIGSEGV", "kill -SEGV $$"],
    ["is killed by SIGABRT", "kill -ABRT $$"],
    ["exits 126", "exit 126"],
    ["exits 127", "exit 127"],
    ["exits 255", "exit 255"],
  ];
  for (const [what, end] of deaths) {
    it(`when spl ${what}, PreToolUse and Stop both exit 2 with a reason on stderr`, () => {
      const p = project({ provider: "none" });
      const bin = fakeSpl(`#!/bin/sh\ncat >/dev/null\n${end}\nsleep 5\nexit 0\n`);
      for (const [event, stdin] of [
        ["PreToolUse", preInput(p.dir)],
        ["Stop", stopInput(p.dir)],
      ] as const) {
        const r = runHook(event, stdin, { projectDir: p.dir, path: [bin] });
        expect(r.code, `${event}: ${r.stderr}`).toBe(2);
        expect(r.stderr.trim(), event).not.toBe("");
      }
    });
  }
});

describe("S-014 fail closed (strict): only Sprintloop's own dist/cli.js is run", () => {
  it("a project that is not named sprintloop but has a dist/cli.js gets no spl: PreToolUse and Stop exit 2", () => {
    const p = project({ provider: "none", commands: ["node tools/step.mjs amber 1"] });
    writeFileSync(join(p.dir, "package.json"), '{ "name": "not-sprintloop", "type": "module" }\n');
    mkdirSync(join(p.dir, "dist"));
    // Another tool's CLI that accepts anything and exits 0.
    writeFileSync(join(p.dir, "dist", "cli.js"), "process.exit(0);\n");
    for (const [event, stdin] of [
      ["PreToolUse", preInput(p.dir)],
      ["Stop", stopInput(p.dir)],
    ] as const) {
      const r = runHook(event, stdin, { projectDir: p.dir, path: [NODE_DIR] });
      expect(r.code, `${event}: ${r.stderr}`).toBe(2);
      expect(r.stderr.trim(), event).not.toBe("");
    }
  });
});

describe("S-014 AC2 (strict): the Stop hook blocks while the DoD of any story in progress fails", () => {
  it("with two stories in progress, a changed locked file of the second one blocks the stop and is named", () => {
    const p = project({ inProgress: ["S-301", "S-302"], commands: ["node tools/step.mjs fern 0"] });
    writeFileSync(join(p.dir, BETA), "weakened\n");
    const r = runHook("Stop", stopInput(p.dir), { projectDir: p.dir, path: [...p.path, NODE_DIR] });
    expect(r.code, r.stderr).toBe(2);
    expect(r.stderr).toContain("S-302");
    expect(r.stderr).toContain(BETA);
  });

  it("with two stories in progress, a changed locked file of the first one blocks the stop and is named", () => {
    const p = project({ inProgress: ["S-301", "S-302"], commands: ["node tools/step.mjs fern 0"] });
    writeFileSync(join(p.dir, ALPHA), "weakened\n");
    const r = runHook("Stop", stopInput(p.dir), { projectDir: p.dir, path: [...p.path, NODE_DIR] });
    expect(r.code, r.stderr).toBe(2);
    expect(r.stderr).toContain("S-301");
    expect(r.stderr).toContain(ALPHA);
  });

  it("still blocks when stop_hook_active is true, with Node on PATH: exit 2 naming the story, DoD run once", () => {
    const p = project({ inProgress: ["S-301"], commands: ["node tools/step.mjs elm 1"] });
    const r = runHook("Stop", stopInput(p.dir, true), {
      projectDir: p.dir,
      path: [...p.path, NODE_DIR],
    });
    expect(r.code, r.stderr).toBe(2);
    expect(r.stderr).toContain("S-301");
    expect(ranLog(p.dir)).toEqual(["elm"]);
  });

  for (const [what, stdin] of [
    ["empty", ""],
    ["not JSON", "{not json"],
    ["a JSON array", "[]"],
    ["JSON null", "null"],
  ] as const) {
    it(`blocks (exit 2) when its stdin is ${what} while a story is in progress`, () => {
      const p = project({ inProgress: ["S-301"], commands: ["node tools/step.mjs oak 1"] });
      const r = runHook("Stop", stdin, { projectDir: p.dir, path: [...p.path, NODE_DIR] });
      expect(r.code, r.stderr).toBe(2);
      expect(r.stderr.trim()).not.toBe("");
    });
  }

  it("blocks (exit 2) when the story in progress has a file that cannot be read", () => {
    const p = project({ inProgress: ["S-301"], commands: ["node tools/step.mjs oak 1"] });
    const file = join(p.dir, ".sprint", "stories", "S-301.md");
    // Still in_progress, but the front matter no longer validates.
    writeFileSync(file, readFileSync(file, "utf8").replace(/^id: .*$/m, "id: [S-301"));
    const r = runHook("Stop", stopInput(p.dir), { projectDir: p.dir, path: [...p.path, NODE_DIR] });
    expect(r.code, r.stderr).toBe(2);
    expect(r.stderr).toContain("S-301");
  });
});

describe("S-014 AC3 (strict): one ledger line per session end, with the session's tokens", () => {
  it(
    "a session started below the root of a project that provides spl as node_modules/.bin/spl appends one line at the root",
    async () => {
      const home = install();
      const p = project({ inProgress: ["S-301"], provider: "devDependency" });
      const s = await session({
        home,
        cwd: join(p.dir, "src"),
        path: p.path,
        steps: [{ text: "done" }],
      });
      expect(s.code, s.output).toBe(0);
      const file = join(p.dir, ".sprint", "ledger.jsonl");
      expect(existsSync(file), s.output).toBe(true);
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      expect(lines).toHaveLength(1);
      const line = JSON.parse(lines[0] as string) as { session_id?: unknown; story?: unknown };
      expect(line.session_id).toBe(s.sessionId);
      expect(line.story).toBe("S-301");
    },
    TIMEOUT * 2,
  );

  it("duration_s runs from the transcript's first timestamp, not from its last one", () => {
    const p = project({ inProgress: ["S-301"] });
    const dir = tempDir("spl-s014-strict-transcript-");
    const main = join(dir, "5f0e9d1c-2b3a-4c5d-8e7f-6a5b4c3d2e1f.jsonl");
    const now = Date.now();
    const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
    const lines = [
      { type: "user", timestamp: at(3600) },
      {
        type: "assistant",
        timestamp: at(3590),
        message: { id: "msg_first", usage: { input_tokens: 1, output_tokens: 1 } },
      },
      {
        type: "assistant",
        timestamp: at(60),
        message: { id: "msg_last", usage: { input_tokens: 1, output_tokens: 1 } },
      },
    ];
    writeFileSync(main, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    const r = runHook(
      "SessionEnd",
      input("SessionEnd", p.dir, { session_id: "strict-duration", transcript_path: main }),
      { projectDir: p.dir, path: p.path },
    );
    expect(r.code, r.stderr).toBe(0);
    const text = readFileSync(join(p.dir, ".sprint", "ledger.jsonl"), "utf8");
    const line = JSON.parse(text.split("\n")[0] as string) as { duration_s?: unknown };
    expect(line.duration_s).toBeTypeOf("number");
    expect(line.duration_s as number).toBeGreaterThanOrEqual(3598);
    expect(line.duration_s as number).toBeLessThanOrEqual(
      3600 + Math.ceil((Date.now() - now) / 1000) + 2,
    );
  });

  it("counts a subagent transcript that 2.1.331 writes in a folder below subagents/ (a Workflow run's agent)", () => {
    const p = project({ inProgress: ["S-301"] });
    const dir = tempDir("spl-s014-strict-transcript-");
    const session = "0b7c2a9e-5d0f-4c1e-9a43-2f1d8e6b7c10";
    const main = join(dir, `${session}.jsonl`);
    const entry = (id: string, n: number, time: string) =>
      JSON.stringify({
        type: "assistant",
        timestamp: time,
        uuid: `${id}-${time}`,
        message: {
          id,
          role: "assistant",
          usage: {
            input_tokens: n,
            output_tokens: 1,
            cache_creation_input_tokens: 10 * n,
            cache_read_input_tokens: 100 * n,
          },
        },
      });
    const user = JSON.stringify({ type: "user", timestamp: "2026-12-01T10:00:00.000Z" });
    // One message written as two lines (two content blocks), as 2.1.331 does.
    writeFileSync(
      main,
      `${user}\n${entry("msg_a", 1, "2026-12-01T10:00:01.000Z")}\n${entry("msg_a", 1, "2026-12-01T10:00:01.100Z")}\n`,
    );
    const subagents = join(dir, session, "subagents");
    mkdirSync(join(subagents, "workflows", "wf_0a1b2c3d-4e5"), { recursive: true });
    writeFileSync(
      join(subagents, "agent-a0000000000000001.jsonl"),
      `${entry("msg_b", 2, "2026-12-01T10:00:02.000Z")}\n`,
    );
    // A Workflow run's agent: 2.1.331 writes it to <session>/subagents/workflows/<run>/.
    writeFileSync(
      join(subagents, "workflows", "wf_0a1b2c3d-4e5", "agent-a0000000000000002.jsonl"),
      `${entry("msg_c", 4, "2026-12-01T10:00:03.000Z")}\n`,
    );
    const r = runHook(
      "SessionEnd",
      input("SessionEnd", p.dir, {
        session_id: "strict-ledger",
        transcript_path: main,
        reason: "other",
      }),
      { projectDir: p.dir, path: p.path },
    );
    expect(r.code, r.stderr).toBe(0);
    const lines = readFileSync(join(p.dir, ".sprint", "ledger.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean);
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] as string) as { tokens?: unknown };
    // msg_a once, msg_b and msg_c: input 1+2+4, output 3, cache 70 and 700.
    expect(line.tokens).toEqual({
      input: 7,
      output: 3,
      cache_creation: 70,
      cache_read: 700,
      total: 780,
    });
  });
});
