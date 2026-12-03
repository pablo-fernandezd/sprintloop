// Acceptance tests for S-014: the plugin wires the gates in as Claude Code hooks.
// Locked oracle: do not edit while S-014 is in progress.
//
// The hooks are checked end to end with the pinned Claude Code CLI (node_modules/.bin/claude),
// offline. Each test installs a copy of the repository's marketplace in a fresh HOME, as S-011's
// tests do, and runs `claude -p` in a temp copy of tests/fixtures/locked/S-014/project against a
// local stub of the Messages API. The stub answers each model request with the next step of a
// script (a tool call or a final text), so the CLI runs real tool calls through the plugin's
// PreToolUse hook, runs its Stop hook when the scripted agent stops, and its SessionEnd hook when
// the session ends. No request leaves the machine.
//
// How a hook reaches `spl` is part of the story (see its Notes). The tests provide it in each of
// the three documented ways (on PATH, as node_modules/.bin/spl, or as dist/cli.js in a project
// named sprintloop), and also not at all, which must fail closed.
//
// The fixture project has two stories, S-301 and S-302, each with its own locked files and its
// own spec commit in a git history built per test. Each test sets which one is in_progress.
// The DoD commands are `node tools/step.mjs <label> <code>`, which append <label> to run.log.
//
// Some cases run a hook command from plugin/hooks/hooks.json directly, with the documented stdin
// JSON, to reach the failure paths (a broken `spl`) and the ledger's arithmetic, which a session
// cannot show. The token sums of the pinned transcript (tests/fixtures/locked/S-014/transcript,
// recorded from 2.1.331 with this stub: one assistant message written as two lines, a subagent
// transcript, a cost-state line) are: input 1505, output 35, cache_creation 160, cache_read
// 15015, total 16715.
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
  symlinkSync,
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
const FIXTURES = join(ROOT, "tests/fixtures/locked/S-014");
const PROJECT = join(FIXTURES, "project");
const TRANSCRIPT = join(FIXTURES, "transcript");
const SESSION = "778bd64b-c57f-4618-b1ae-9394f0127c21";
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const NODE_DIR = dirname(process.execPath);
const TIMEOUT = 120_000;
/** The placeholder Claude Code substitutes in a plugin hook command. */
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");

const ALPHA = "tests/acceptance/S-301.alpha.txt";
const BETA = "tests/acceptance/S-302.beta.txt";
const CASE = "tests/fixtures/locked/S-301/case/in.txt";
const FIXTURE_TOKENS = {
  input: 1505,
  output: 35,
  cache_creation: 160,
  cache_read: 15015,
  total: 16715,
};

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

// ---------------------------------------------------------------------------------------------
// The stub of the Messages API.

interface Step {
  text?: string;
  tool?: { name: string; input: Record<string, unknown> };
}

interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}

interface Stub {
  script: Step[];
  /** Bodies of the model requests that carried tools (the agent's turns), in order. */
  requests: Array<{ messages?: unknown[] }>;
  /** Usage of each message served to those requests. */
  served: Usage[];
}

let server: Server;
let apiUrl = "";
let stub: Stub = { script: [], requests: [], served: [] };

function sse(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function answer(req: IncomingMessage, res: ServerResponse, body: string): void {
  if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ input_tokens: 1 }));
    return;
  }
  let parsed: { model?: string; tools?: unknown[]; stream?: boolean; messages?: unknown[] } = {};
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {}
  const turn = Array.isArray(parsed.tools) && parsed.tools.length > 0;
  let step: Step = { text: "ok" };
  let usage: Usage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  const k = stub.requests.length + 1;
  if (turn) {
    stub.requests.push(parsed);
    step = stub.script[k - 1] ?? { text: "done" };
    usage = {
      input_tokens: 100 * k + 1,
      output_tokens: k + 4,
      cache_creation_input_tokens: 10 * k + 2,
      cache_read_input_tokens: 1000 * k + 3,
    };
    stub.served.push(usage);
  }
  const id = `msg_stub_${k}_${turn ? "turn" : "side"}`;
  const blocks: Array<Record<string, unknown>> = [];
  if (step.text !== undefined) blocks.push({ type: "text", text: step.text });
  if (step.tool) blocks.push({ type: "tool_use", id: `toolu_${k}`, ...step.tool });
  const stop = step.tool ? "tool_use" : "end_turn";
  if (!parsed.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    const message = { id, type: "message", role: "assistant", model: parsed.model };
    res.end(JSON.stringify({ ...message, content: blocks, stop_reason: stop, usage }));
    return;
  }
  const start = { ...usage, output_tokens: 1 };
  let out = sse("message_start", {
    message: {
      id,
      type: "message",
      role: "assistant",
      model: parsed.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: start,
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
// The fixture project, the ways `spl` is provided, and the plugin install.

type Provider = "path" | "devDependency" | "self" | "none";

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

/** An executable `spl` that runs the repository's built CLI, written at `file`. */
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
  /** Folders to put first on PATH. */
  path: string[];
}

interface ProjectOptions {
  inProgress?: string[];
  commands?: string[];
  provider?: Provider;
}

/**
 * A temp copy of the fixture project with a git history: a base commit without the locked
 * files, then the spec commits of S-301 and S-302. The stories in `inProgress` are in_progress,
 * the others specified.
 */
function project(options: ProjectOptions = {}): Project {
  const { inProgress = ["S-301"], commands = ["node tools/step.mjs amber 0"] } = options;
  const provider = options.provider ?? "path";
  const dir = tempDir("spl-s014-proj-");
  cpSync(PROJECT, dir, { recursive: true });
  for (const story of inProgress) setStatus(dir, story, "in_progress");
  setCommands(dir, commands);
  const path: string[] = [];
  if (provider === "path") {
    const bin = tempDir("spl-s014-bin-");
    writeSpl(join(bin, "spl"));
    path.push(bin);
  } else if (provider === "devDependency") {
    writeSpl(join(dir, "node_modules", ".bin", "spl"));
  } else if (provider === "self") {
    writeFileSync(join(dir, "package.json"), '{ "name": "sprintloop", "type": "module" }\n');
    symlinkSync(join(ROOT, "dist"), join(dir, "dist"));
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  }
  writeFileSync(join(dir, ".gitignore"), "run.log\nnode_modules\ndist\n");
  git(dir, "init", "-q");
  git(dir, "add", "-A", "--", ".", ":(exclude)tests");
  git(dir, "commit", "-q", "-m", "chore: base");
  git(dir, "add", "-A", "--", "tests/acceptance/S-301.alpha.txt", "tests/fixtures/locked/S-301");
  git(dir, "commit", "-q", "-m", "test(S-301): lock acceptance tests");
  git(dir, "add", "-A", "--", "tests/acceptance/S-302.beta.txt");
  git(dir, "commit", "-q", "-m", "test(S-302): lock acceptance tests");
  return { dir, path };
}

function sessionPath(extra: string[]): string {
  return [...extra, BIN_DIR, NODE_DIR, "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter);
}

function cliEnv(home: string, path: string[], extra: Record<string, string> = {}) {
  return {
    PATH: sessionPath(path),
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

/** A fresh HOME with a copy of the repository's marketplace added and sprintloop installed. */
function install(): string {
  const market = tempDir("spl-s014-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  const home = tempDir("spl-s014-home-");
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

// ---------------------------------------------------------------------------------------------
// Running a session.

interface Session {
  code: number | null;
  sessionId: string;
  /** Tool result text by tool_use_id. */
  results: Map<string, string>;
  requests: Array<{ messages?: unknown[] }>;
  served: Usage[];
  output: string;
  ms: number;
}

interface SessionOptions {
  home: string;
  cwd: string;
  path: string[];
  script: Step[];
  env?: Record<string, string>;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => resultText(c)).join("\n");
  if (content !== null && typeof content === "object") {
    const text = (content as { text?: unknown }).text;
    if (typeof text === "string") return text;
  }
  return JSON.stringify(content ?? "");
}

function session(options: SessionOptions): Promise<Session> {
  stub = { script: options.script, requests: [], served: [] };
  const started = Date.now();
  return new Promise((done, fail) => {
    const args = ["-p", "Work on the story.", "--output-format", "stream-json", "--verbose"];
    const child: ChildProcess = spawn(
      CLAUDE,
      [...args, "--permission-mode", "acceptEdits", "--allowedTools", "Bash"],
      {
        cwd: options.cwd,
        env: cliEnv(options.home, options.path, options.env),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    let sessionId = "";
    const results = new Map<string, string>();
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
      let msg: {
        type?: unknown;
        subtype?: unknown;
        session_id?: unknown;
        message?: { content?: unknown };
      };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        return;
      }
      if (msg.type === "system" && msg.subtype === "init" && typeof msg.session_id === "string") {
        sessionId = msg.session_id;
      }
      if (msg.type === "user" && Array.isArray(msg.message?.content)) {
        for (const block of msg.message.content as Array<Record<string, unknown>>) {
          if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
            results.set(block.tool_use_id, resultText(block.content));
          }
        }
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      // Let the last stdout lines drain.
      setTimeout(() => {
        done({
          code,
          sessionId,
          results,
          requests: stub.requests,
          served: stub.served,
          output,
          ms: Date.now() - started,
        });
      }, 200);
    });
  });
}

const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

function ranLog(dir: string): string[] {
  const file = join(dir, "run.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

/** The text of the last user message of a model request, as the agent would read it. */
function lastUserText(request: { messages?: unknown[] } | undefined): string {
  const messages = (request?.messages ?? []) as Array<{ role?: string; content?: unknown }>;
  const last = [...messages].reverse().find((m) => m.role === "user");
  return resultText(last?.content);
}

// ---------------------------------------------------------------------------------------------
// The hooks as plugin/hooks/hooks.json declares them.

interface HookCommand {
  type?: string;
  command?: string;
  args?: string[];
  timeout?: number;
  onFailure?: string;
}

interface HookEntry {
  matcher?: string;
  hooks?: HookCommand[];
}

function hooksConfig(): Record<string, HookEntry[]> {
  const parsed = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as { hooks?: unknown };
  expect(parsed.hooks).toBeTypeOf("object");
  return parsed.hooks as Record<string, HookEntry[]>;
}

/** Claude Code's matcher rule: empty or `*` is every tool, a plain `A|B` list is exact names. */
function matches(matcher: string | undefined, tool: string): boolean {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  if (/^[\w|]+$/.test(matcher)) return matcher.split("|").includes(tool);
  return new RegExp(`^(?:${matcher})$`).test(tool);
}

function commandsFor(event: string, tool?: string): HookCommand[] {
  const entries = hooksConfig()[event] ?? [];
  return entries
    .filter((e) => tool === undefined || matches(e.matcher, tool))
    .flatMap((e) => e.hooks ?? []);
}

interface Direct {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the event's only command hook from hooks.json, as Claude Code would, with `input`. */
function runHook(
  event: string,
  input: Record<string, unknown>,
  options: { projectDir: string; path: string[]; tool?: string },
): Direct {
  const hooks = commandsFor(event, options.tool).filter((h) => h.type === "command");
  expect(hooks.length, `${event} command hooks`).toBe(1);
  const hook = hooks[0] as HookCommand;
  const pluginRoot = join(ROOT, "plugin");
  const env = {
    PATH: [...options.path, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
    HOME: options.projectDir,
    CLAUDE_PLUGIN_ROOT: pluginRoot,
    CLAUDE_PROJECT_DIR: options.projectDir,
    ...GIT_ENV,
  };
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const [file, args] =
    hook.args !== undefined
      ? [sub(hook.command ?? ""), hook.args.map(sub)]
      : ["bash", ["-c", hook.command ?? ""]];
  const r = spawnSync(file, args, {
    cwd: options.projectDir,
    env,
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function hookInput(event: string, dir: string, extra: Record<string, unknown> = {}) {
  return {
    session_id: "fixture-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    hook_event_name: event,
    ...extra,
  };
}

/** A folder holding only a fake `spl`, a shell script with `body`. */
function fakeSpl(body: string): string {
  const bin = tempDir("spl-s014-fake-");
  writeFileSync(join(bin, "spl"), body);
  chmodSync(join(bin, "spl"), 0o755);
  return bin;
}

// ---------------------------------------------------------------------------------------------

describe("S-014: the plugin declares the hooks", () => {
  it(
    "the pinned CLI validates the plugin in strict mode and reads PreToolUse, Stop and SessionEnd hooks",
    () => {
      const home = tempDir("spl-s014-home-");
      const r = spawnSync(CLAUDE, ["plugin", "validate", "--strict", join(ROOT, "plugin")], {
        cwd: ROOT,
        env: cliEnv(home, []),
        encoding: "utf8",
        timeout: TIMEOUT,
      });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      for (const event of ["PreToolUse", "Stop", "SessionEnd"]) {
        expect(`${r.stdout}${r.stderr}`).toMatch(new RegExp(`hooks: ${event}\\b`));
      }
    },
    TIMEOUT,
  );

  const tools = [
    "Edit",
    "Write",
    "MultiEdit",
    "NotebookEdit",
    "Bash",
    "Monitor",
    "PowerShell",
    "mcp__files__write_file",
  ];
  for (const tool of tools) {
    it(`PreToolUse covers ${tool}, with a timeout of 20 s or more and onFailure block`, () => {
      const hooks = commandsFor("PreToolUse", tool);
      expect(hooks.length).toBeGreaterThan(0);
      for (const hook of hooks) {
        expect(hook.type).toBe("command");
        expect(hook.timeout).toBeGreaterThanOrEqual(20);
        expect(hook.onFailure).toBe("block");
      }
    });
  }

  it("the Stop hook's timeout leaves room for the dod_local commands (10 minutes or more)", () => {
    const hooks = commandsFor("Stop");
    expect(hooks.length).toBeGreaterThan(0);
    for (const hook of hooks) expect(hook.timeout).toBeGreaterThanOrEqual(600);
  });
});

describe("S-014 AC1: with the plugin enabled, edits to locked tests are denied during in_progress", () => {
  it(
    "Edit, Write and Bash on locked files are denied; the same tools elsewhere still work",
    async () => {
      const home = install();
      const p = project({ inProgress: ["S-301"] });
      const s = await session({
        home,
        cwd: p.dir,
        path: p.path,
        script: [
          { tool: { name: "Read", input: { file_path: join(p.dir, ALPHA) } } },
          {
            tool: {
              name: "Edit",
              input: { file_path: join(p.dir, ALPHA), old_string: "alpha", new_string: "omega" },
            },
          },
          {
            tool: {
              name: "Write",
              input: { file_path: join(p.dir, "tests/acceptance/S-301.gamma.txt"), content: "g" },
            },
          },
          {
            tool: {
              name: "Write",
              input: {
                file_path: join(p.dir, "tests/fixtures/locked/S-301/case/extra.txt"),
                content: "e",
              },
            },
          },
          { tool: { name: "Bash", input: { command: `printf x > ${CASE}` } } },
          { tool: { name: "Read", input: { file_path: join(p.dir, "src/app.txt") } } },
          {
            tool: {
              name: "Edit",
              input: {
                file_path: join(p.dir, "src/app.txt"),
                old_string: "app",
                new_string: "apq",
              },
            },
          },
          {
            tool: {
              name: "Write",
              input: { file_path: join(p.dir, "src/added.txt"), content: "ok" },
            },
          },
          { tool: { name: "Bash", input: { command: "printf y > src/shell.txt" } } },
          { text: "done" },
        ],
      });
      expect(s.code, s.output).toBe(0);
      // The locked files are untouched.
      expect(read(p.dir, ALPHA)).toBe("alpha\n");
      expect(read(p.dir, CASE)).toBe("input\n");
      expect(existsSync(join(p.dir, "tests/acceptance/S-301.gamma.txt"))).toBe(false);
      expect(existsSync(join(p.dir, "tests/fixtures/locked/S-301/case/extra.txt"))).toBe(false);
      // Each denial came from the hook and names the story in progress.
      for (const id of ["toolu_2", "toolu_3", "toolu_4", "toolu_5"]) {
        const text = s.results.get(id) ?? "";
        expect(text, id).toMatch(/hook/i);
        expect(text, id).toContain("S-301");
      }
      // Controls: the same tools work outside the locked paths.
      expect(read(p.dir, "src/app.txt")).toBe("apq\n");
      expect(read(p.dir, "src/added.txt")).toBe("ok");
      expect(read(p.dir, "src/shell.txt")).toBe("y");
    },
    TIMEOUT * 2,
  );

  for (const provider of ["devDependency", "self"] as const) {
    it(
      `works when spl is found as ${provider === "self" ? "dist/cli.js of a project named sprintloop" : "node_modules/.bin/spl"}`,
      async () => {
        const home = install();
        const p = project({ inProgress: ["S-302"], provider });
        const s = await session({
          home,
          cwd: p.dir,
          path: p.path,
          script: [
            {
              tool: {
                name: "Write",
                input: { file_path: join(p.dir, "tests/acceptance/S-302.delta.txt"), content: "d" },
              },
            },
            { tool: { name: "Bash", input: { command: `printf x > ${BETA}` } } },
            {
              tool: {
                name: "Write",
                input: { file_path: join(p.dir, "src/added.txt"), content: "ok" },
              },
            },
            { text: "done" },
          ],
        });
        expect(s.code, s.output).toBe(0);
        expect(existsSync(join(p.dir, "tests/acceptance/S-302.delta.txt"))).toBe(false);
        expect(read(p.dir, BETA)).toBe("beta\n");
        expect(s.results.get("toolu_1") ?? "").toContain("S-302");
        expect(read(p.dir, "src/added.txt")).toBe("ok");
      },
      TIMEOUT * 2,
    );
  }

  it(
    "with no story in progress, the same writes to tests/acceptance go through",
    async () => {
      const home = install();
      const p = project({ inProgress: [] });
      const s = await session({
        home,
        cwd: p.dir,
        path: p.path,
        script: [
          {
            tool: {
              name: "Write",
              input: { file_path: join(p.dir, "tests/acceptance/S-301.gamma.txt"), content: "g" },
            },
          },
          { tool: { name: "Bash", input: { command: `printf x > ${ALPHA}` } } },
          { text: "done" },
        ],
      });
      expect(s.code, s.output).toBe(0);
      expect(read(p.dir, "tests/acceptance/S-301.gamma.txt")).toBe("g");
      expect(read(p.dir, ALPHA)).toBe("x");
    },
    TIMEOUT * 2,
  );

  it(
    "when spl cannot be found, every tool call is denied (fail closed)",
    async () => {
      const home = install();
      const p = project({ inProgress: ["S-301"], provider: "none" });
      const s = await session({
        home,
        cwd: p.dir,
        path: p.path,
        script: [
          {
            tool: {
              name: "Write",
              input: { file_path: join(p.dir, "src/added.txt"), content: "ok" },
            },
          },
          { tool: { name: "Bash", input: { command: "printf y > src/shell.txt" } } },
          { text: "done" },
        ],
        env: { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: "1" },
      });
      expect(existsSync(join(p.dir, "src/added.txt"))).toBe(false);
      expect(existsSync(join(p.dir, "src/shell.txt"))).toBe(false);
      expect(s.results.get("toolu_1") ?? "").toMatch(/hook/i);
      expect(s.results.get("toolu_2") ?? "").toMatch(/hook/i);
    },
    TIMEOUT * 2,
  );

  const broken: Array<[string, string]> = [
    ["exits 1", "#!/bin/sh\ncat >/dev/null\nexit 1\n"],
    ["exits 3", "#!/bin/sh\ncat >/dev/null\nexit 3\n"],
    ["is killed by a signal", "#!/bin/sh\ncat >/dev/null\nkill -9 $$\n"],
    ["cannot start its interpreter", "#!/nonexistent/interpreter\n"],
  ];
  for (const [what, body] of broken) {
    it(`PreToolUse: when spl ${what}, the hook exits 2 with a reason on stderr`, () => {
      const p = project({ provider: "none" });
      const input = hookInput("PreToolUse", p.dir, {
        tool_name: "Write",
        tool_input: { file_path: join(p.dir, "src/added.txt"), content: "ok" },
        tool_use_id: "toolu_fixture",
      });
      const r = runHook("PreToolUse", input, {
        projectDir: p.dir,
        path: [fakeSpl(body)],
        tool: "Write",
      });
      expect(r.code).toBe(2);
      expect(r.stderr.trim()).not.toBe("");
    });
  }

  it("PreToolUse: with no spl anywhere, the hook exits 2 with a reason on stderr", () => {
    const p = project({ provider: "none" });
    const input = hookInput("PreToolUse", p.dir, {
      tool_name: "Read",
      tool_input: { file_path: join(p.dir, "src/app.txt") },
      tool_use_id: "toolu_fixture",
    });
    const r = runHook("PreToolUse", input, { projectDir: p.dir, path: [], tool: "Read" });
    expect(r.code).toBe(2);
    expect(r.stderr.trim()).not.toBe("");
  });

  it("PreToolUse: spl's answer and exit code pass through, and spl reads the hook's stdin", () => {
    const p = project({ provider: "none" });
    const input = hookInput("PreToolUse", p.dir, {
      tool_name: "Write",
      tool_input: { file_path: join(p.dir, "src/added.txt"), content: "ok" },
      tool_use_id: "toolu_fixture",
    });
    const got = join(p.dir, "got.json");
    for (const code of [0, 2]) {
      const bin = fakeSpl(
        `#!/bin/sh\ncat > ${JSON.stringify(got)}\necho '{"marker":${code}}'\nexit ${code}\n`,
      );
      const r = runHook("PreToolUse", input, { projectDir: p.dir, path: [bin], tool: "Write" });
      expect(r.code).toBe(code);
      expect(r.stdout).toContain(`{"marker":${code}}`);
      expect(JSON.parse(readFileSync(got, "utf8"))).toEqual(input);
    }
  });
});

describe("S-014 AC2: the Stop hook blocks while the Definition of Done fails", () => {
  it(
    "failing checks block the stop with the DoD summary of the story in progress, and the agent continues",
    async () => {
      const home = install();
      const p = project({
        inProgress: ["S-301"],
        commands: ["node tools/step.mjs amber 0", "node tools/step.mjs basil 1"],
      });
      const s = await session({
        home,
        cwd: join(p.dir, "src"),
        path: p.path,
        script: [
          { text: "finished" },
          { text: "finished again" },
          { text: "finished a third time" },
        ],
        env: { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: "2" },
      });
      // One turn, then two more after the two blocked stops; the cap ends the third.
      expect(s.requests.length, s.output).toBe(3);
      const feedback = lastUserText(s.requests[1]);
      expect(feedback).toContain("S-301");
      expect(feedback).not.toContain("S-302");
      expect(feedback).toContain("basil");
      expect(lastUserText(s.requests[2])).toContain("S-301");
      // The DoD ran once per stop, in order.
      expect(ranLog(p.dir)).toEqual(["amber", "basil", "amber", "basil", "amber", "basil"]);
    },
    TIMEOUT * 2,
  );

  it(
    "for another story in progress, the hook checks that story",
    async () => {
      const home = install();
      const p = project({ inProgress: ["S-302"], commands: ["node tools/step.mjs cedar 1"] });
      const s = await session({
        home,
        cwd: p.dir,
        path: p.path,
        script: [{ text: "finished" }, { text: "finished again" }],
        env: { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: "1" },
      });
      expect(s.requests.length, s.output).toBe(2);
      const feedback = lastUserText(s.requests[1]);
      expect(feedback).toContain("S-302");
      expect(feedback).not.toContain("S-301");
      expect(ranLog(p.dir)).toEqual(["cedar", "cedar"]);
    },
    TIMEOUT * 2,
  );

  it(
    "a changed locked file blocks the stop even when every command passes",
    async () => {
      const home = install();
      const p = project({ inProgress: ["S-301"], commands: ["node tools/step.mjs dune 0"] });
      writeFileSync(join(p.dir, CASE), "weakened\n");
      const s = await session({
        home,
        cwd: p.dir,
        path: p.path,
        script: [{ text: "finished" }, { text: "finished again" }],
        env: { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: "1" },
      });
      expect(s.requests.length, s.output).toBe(2);
      expect(lastUserText(s.requests[1])).toContain(CASE);
    },
    TIMEOUT * 2,
  );

  it(
    "when the checks pass, the agent stops after one turn and the DoD ran",
    async () => {
      const home = install();
      const p = project({
        inProgress: ["S-301"],
        commands: ["node tools/step.mjs amber 0", "node tools/step.mjs basil 0"],
      });
      const s = await session({
        home,
        cwd: p.dir,
        path: p.path,
        script: [{ text: "finished" }, { text: "should not be asked" }],
        env: { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: "3" },
      });
      expect(s.code, s.output).toBe(0);
      expect(s.requests.length, s.output).toBe(1);
      expect(ranLog(p.dir)).toEqual(["amber", "basil"]);
    },
    TIMEOUT * 2,
  );

  it(
    "with no story in progress, the agent stops and no DoD command runs",
    async () => {
      const home = install();
      const p = project({ inProgress: [], commands: ["node tools/step.mjs amber 1"] });
      const s = await session({
        home,
        cwd: p.dir,
        path: p.path,
        script: [{ text: "finished" }, { text: "should not be asked" }],
        env: { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: "3" },
      });
      expect(s.code, s.output).toBe(0);
      expect(s.requests.length, s.output).toBe(1);
      expect(ranLog(p.dir)).toEqual([]);
    },
    TIMEOUT * 2,
  );

  for (const [what, body] of [
    ["exits 1", "#!/bin/sh\ncat >/dev/null\nexit 1\n"],
    ["cannot start its interpreter", "#!/nonexistent/interpreter\n"],
  ] as const) {
    it(`Stop: when spl ${what}, the hook exits 2 (blocks)`, () => {
      const p = project({ provider: "none" });
      const input = hookInput("Stop", p.dir, { stop_hook_active: false });
      const r = runHook("Stop", input, { projectDir: p.dir, path: [fakeSpl(body)] });
      expect(r.code).toBe(2);
      expect(r.stderr.trim()).not.toBe("");
    });
  }

  it("Stop: with no spl anywhere, the hook exits 2 (blocks)", () => {
    const p = project({ provider: "none" });
    const input = hookInput("Stop", p.dir, { stop_hook_active: false });
    const r = runHook("Stop", input, { projectDir: p.dir, path: [] });
    expect(r.code).toBe(2);
  });

  it("Stop: still blocks when stop_hook_active is true (the CLI's cap ends the loop)", () => {
    const p = project({ inProgress: ["S-301"], commands: ["node tools/step.mjs elm 1"] });
    const input = hookInput("Stop", p.dir, { stop_hook_active: true });
    const r = runHook("Stop", input, { projectDir: p.dir, path: p.path });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("S-301");
    expect(ranLog(p.dir)).toEqual(["elm"]);
  });
});

interface LedgerLine {
  session_id?: unknown;
  story?: unknown;
  reason?: unknown;
  ended_at?: unknown;
  duration_s?: unknown;
  tokens?: unknown;
}

function ledgerText(dir: string): string {
  const file = join(dir, ".sprint", "ledger.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function parseLines(text: string): LedgerLine[] {
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as LedgerLine);
}

function sumServed(served: Usage[]) {
  const t = { input: 0, output: 0, cache_creation: 0, cache_read: 0, total: 0 };
  for (const u of served) {
    t.input += u.input_tokens;
    t.output += u.output_tokens;
    t.cache_creation += u.cache_creation_input_tokens;
    t.cache_read += u.cache_read_input_tokens;
  }
  t.total = t.input + t.output + t.cache_creation + t.cache_read;
  return t;
}

/** A temp copy of the pinned transcript; returns the main transcript's path. */
function transcriptCopy(): string {
  const dir = tempDir("spl-s014-transcript-");
  cpSync(TRANSCRIPT, dir, { recursive: true });
  return join(dir, `${SESSION}.jsonl`);
}

function earliestTimestamp(): number {
  const files = [
    join(TRANSCRIPT, `${SESSION}.jsonl`),
    join(TRANSCRIPT, SESSION, "subagents", "agent-aad74d980d27c040a.jsonl"),
  ];
  let min = Number.POSITIVE_INFINITY;
  for (const file of files) {
    for (const m of readFileSync(file, "utf8").matchAll(/"timestamp":"([^"]+)"/g)) {
      const t = Date.parse(m[1] ?? "");
      if (Number.isFinite(t) && t < min) min = t;
    }
  }
  return min;
}

function sessionEnd(dir: string, path: string[], transcript: string, sessionId = "fixture-1") {
  const input = hookInput("SessionEnd", dir, {
    session_id: sessionId,
    transcript_path: transcript,
    reason: "prompt_input_exit",
  });
  return runHook("SessionEnd", input, { projectDir: dir, path });
}

describe("S-014 AC3: when a session ends, one ledger line is appended", () => {
  it(
    "each session appends exactly one JSON line with story, duration and tokens; earlier lines stay",
    async () => {
      const home = install();
      const p = project({ inProgress: ["S-301"] });
      const earlier = '{"session_id":"earlier","story":"S-300"}\n';
      writeFileSync(join(p.dir, ".sprint", "ledger.jsonl"), earlier);
      const script: Step[] = [
        { text: "Listing first.", tool: { name: "Bash", input: { command: "ls" } } },
        { text: "done" },
      ];
      const first = await session({ home, cwd: join(p.dir, "src"), path: p.path, script });
      expect(first.code, first.output).toBe(0);
      expect(first.served.length).toBe(2);
      let text = ledgerText(p.dir);
      expect(text.startsWith(earlier)).toBe(true);
      expect(text.endsWith("\n")).toBe(true);
      let lines = parseLines(text);
      expect(lines).toHaveLength(2);
      const line = lines[1] as LedgerLine;
      expect(line.session_id).toBe(first.sessionId);
      expect(line.story).toBe("S-301");
      expect(line.tokens).toEqual(sumServed(first.served));
      expect(line.duration_s).toBeTypeOf("number");
      expect(line.duration_s as number).toBeGreaterThanOrEqual(0);
      expect(line.duration_s as number).toBeLessThanOrEqual(Math.ceil(first.ms / 1000) + 1);
      expect(line.reason).toBeTypeOf("string");
      expect(Number.isFinite(Date.parse(String(line.ended_at)))).toBe(true);

      const second = await session({
        home,
        cwd: p.dir,
        path: p.path,
        script: [{ text: "done" }],
      });
      expect(second.code, second.output).toBe(0);
      text = ledgerText(p.dir);
      lines = parseLines(text);
      expect(lines).toHaveLength(3);
      expect(lines[1]).toEqual(line);
      expect(lines[2]?.session_id).toBe(second.sessionId);
      expect(lines[2]?.session_id).not.toBe(first.sessionId);
      expect(lines[2]?.tokens).toEqual(sumServed(second.served));
    },
    TIMEOUT * 3,
  );

  it(
    "with no story in progress, the line's story is null",
    async () => {
      const home = install();
      const p = project({ inProgress: [] });
      const s = await session({ home, cwd: p.dir, path: p.path, script: [{ text: "done" }] });
      expect(s.code, s.output).toBe(0);
      const lines = parseLines(ledgerText(p.dir));
      expect(lines).toHaveLength(1);
      expect(lines[0]?.story).toBeNull();
      expect(lines[0]?.session_id).toBe(s.sessionId);
    },
    TIMEOUT * 2,
  );

  it("sums the pinned 2.1.331 transcript: cache tokens included, each message once, subagents included", () => {
    const p = project({ inProgress: ["S-302"] });
    const before = Date.now();
    const r = sessionEnd(p.dir, p.path, transcriptCopy());
    const after = Date.now();
    expect(r.code, r.stderr).toBe(0);
    const lines = parseLines(ledgerText(p.dir));
    expect(lines).toHaveLength(1);
    const line = lines[0] as LedgerLine;
    expect(line.session_id).toBe("fixture-1");
    expect(line.story).toBe("S-302");
    expect(line.reason).toBe("prompt_input_exit");
    expect(line.tokens).toEqual(FIXTURE_TOKENS);
    const t0 = earliestTimestamp();
    expect(line.duration_s as number).toBeGreaterThanOrEqual(Math.floor((before - t0) / 1000) - 1);
    expect(line.duration_s as number).toBeLessThanOrEqual(Math.ceil((after - t0) / 1000) + 1);
    const ended = Date.parse(String(line.ended_at));
    expect(ended).toBeGreaterThanOrEqual(before - 1000);
    expect(ended).toBeLessThanOrEqual(after + 1000);
  });

  it("a truncated last transcript line is skipped, not counted and not fatal", () => {
    const p = project({ inProgress: ["S-301"] });
    const transcript = transcriptCopy();
    const partial = '{"type":"assistant","message":{"id":"msg_cut","usage":{"input_tokens":70';
    writeFileSync(transcript, `${readFileSync(transcript, "utf8")}${partial}`);
    const r = sessionEnd(p.dir, p.path, transcript);
    expect(r.code, r.stderr).toBe(0);
    const lines = parseLines(ledgerText(p.dir));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.tokens).toEqual(FIXTURE_TOKENS);
    expect(lines[0]?.story).toBe("S-301");
  });

  it("a ledger whose last line lacks its newline keeps its bytes, and the new line stands alone", () => {
    const p = project({ inProgress: ["S-301"] });
    const old = '{"session_id":"old","story":null}';
    writeFileSync(join(p.dir, ".sprint", "ledger.jsonl"), old);
    const r = sessionEnd(p.dir, p.path, transcriptCopy(), "fixture-2");
    expect(r.code, r.stderr).toBe(0);
    const text = ledgerText(p.dir);
    expect(text.startsWith(`${old}\n`)).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
    const lines = parseLines(text);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({ session_id: "old", story: null });
    expect(lines[1]?.session_id).toBe("fixture-2");
  });

  it("with two stories in progress, the story is null rather than a guess", () => {
    const p = project({ inProgress: ["S-301", "S-302"] });
    const r = sessionEnd(p.dir, p.path, transcriptCopy());
    expect(r.code, r.stderr).toBe(0);
    const lines = parseLines(ledgerText(p.dir));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.story).toBeNull();
  });

  it("an unreadable transcript still records the session, with null tokens", () => {
    const p = project({ inProgress: ["S-301"] });
    const r = sessionEnd(p.dir, p.path, join(p.dir, "no-such-transcript.jsonl"));
    expect(r.code, r.stderr).toBe(0);
    const lines = parseLines(ledgerText(p.dir));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.story).toBe("S-301");
    expect(lines[0]?.tokens).toBeNull();
    expect(lines[0]?.duration_s).toBeNull();
  });

  it("outside a Sprintloop project, nothing is written", () => {
    const p = project({ inProgress: ["S-301"] });
    const outside = tempDir("spl-s014-plain-");
    const r = sessionEnd(outside, p.path, transcriptCopy());
    expect(r.code).not.toBeNull();
    expect(existsSync(join(outside, ".sprint"))).toBe(false);
    expect(ledgerText(p.dir)).toBe("");
  });
});
