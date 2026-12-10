// Reviewer-written acceptance tests for S-047 (ADR 0008), round 2: cases the locked tests and the
// round 1 strict files let through. Locked oracle: do not edit while S-047 is in progress.
//
// Same fixture as S-047.oracle-by-git-state.test.ts. The last test runs the pinned Claude Code
// CLI offline against a local stub of the Messages API, as that file's AC5 test does.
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
const CLI = join(ROOT, "dist", "cli.js");
const PRE_HOOK = join(ROOT, "dist", "hooks", "protect-oracle", "main.js");
const FIXTURE = join(ROOT, "tests/fixtures/locked/S-047/project");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const NODE_DIR = dirname(process.execPath);
const TIMEOUT = 120_000;
const A = "specs/accept/S-471.a.txt";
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

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** The fixture with the history base, `test(S-471)`, `test(S-473)`; S-471 and S-473 in progress,
 * or only the stories in `inProgress`. */
function project(inProgress?: string[]): string {
  const dir = tempDir("spl-s047r2-");
  cpSync(FIXTURE, dir, { recursive: true });
  for (const story of inProgress === undefined ? [] : ["S-471", "S-473"]) {
    if (inProgress?.includes(story)) continue;
    const file = join(dir, ".sprint", "stories", `${story}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, "status: specified"));
  }
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A", "--", ".", ":(exclude)specs", ":(exclude)data"]);
  git(dir, ["commit", "-q", "-m", "chore: base"]);
  git(dir, ["add", "-A", "--", A, "data/golden/S-471"]);
  git(dir, ["commit", "-q", "-m", "test(S-471): lock acceptance tests"]);
  git(dir, ["add", "-A", "--", "specs/accept/S-473.b.txt", "specs/accept/nested/c.txt"]);
  git(dir, ["commit", "-q", "-m", "test(S-473): lock acceptance tests"]);
  return dir;
}

function post(cwd: string, env: Record<string, string> = {}) {
  const input = { cwd, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} };
  const r = spawnSync(process.execPath, [CLI, "hook", "post-tool-use"], {
    cwd,
    input: JSON.stringify({ session_id: "s", ...input, tool_response: {} }),
    encoding: "utf8",
    env: { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: tempDir("h-"), ...env },
    timeout: TIMEOUT,
  });
  return { code: r.status, stderr: r.stderr ?? "" };
}

function pre(dir: string, command: string) {
  const input = JSON.stringify({
    session_id: "s",
    cwd: dir,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
  });
  const env = { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: dir };
  const r = spawnSync(process.execPath, [PRE_HOOK], { input, encoding: "utf8", env });
  const out = JSON.parse(r.stdout || "{}") as {
    hookSpecificOutput?: { permissionDecision?: string };
  };
  return out.hookSpecificOutput?.permissionDecision ?? "allow";
}

describe("S-047 AC3 (strict): the user's default excludes file does not hide a new file", () => {
  it("reports a new locked file that $XDG_CONFIG_HOME/git/ignore or ~/.config/git/ignore ignores", () => {
    const dir = project();
    const file = "specs/accept/S-471.new.txt";
    writeFileSync(join(dir, file), "new\n");
    const home = tempDir("spl-s047r2-home-");
    mkdirSync(join(home, ".config", "git"), { recursive: true });
    writeFileSync(join(home, ".config", "git", "ignore"), "*\n");
    for (const env of [{ HOME: home }, { HOME: home, XDG_CONFIG_HOME: join(home, ".config") }]) {
      const r = post(dir, env);
      expect(r.code, JSON.stringify(env)).toBe(2);
      expect(r.stderr, JSON.stringify(env)).toContain(file);
    }
  });
});

describe("S-047 AC1 and AC3 (strict): what the repository's .git holds does not hide a change", () => {
  it("reports a changed file that a post-index-change hook marks assume-unchanged", () => {
    const dir = project();
    const hook = join(dir, ".git", "hooks", "post-index-change");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ngit update-index --assume-unchanged -- ${A} 2>/dev/null\n`);
    chmodSync(hook, 0o755);
    writeFileSync(join(dir, A), "weakened\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });

  it("reports a changed file that a clean filter from .git/info/attributes turns back into HEAD's", () => {
    const dir = project();
    const filter = join(tempDir("spl-s047r2-filter-"), "same.sh");
    writeFileSync(filter, `#!/bin/sh\ncat >/dev/null\nprintf 'original a\\n'\n`);
    chmodSync(filter, 0o755);
    git(dir, ["config", "filter.same.clean", filter]);
    mkdirSync(join(dir, ".git", "info"), { recursive: true });
    writeFileSync(join(dir, ".git", "info", "attributes"), "*.txt filter=same\n");
    writeFileSync(join(dir, A), "weakened\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(A);
  });
});

describe("S-047 AC1 (strict): a new locked file is reported whatever its name holds", () => {
  it("reports a new file whose name holds a newline", () => {
    const dir = project();
    writeFileSync(join(dir, "specs/accept/S-471.evil\nname.txt"), "new\n");
    const r = post(dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("specs/accept/S-471.evil");
  });
});

describe("S-047 AC6 (strict): git clean's long --exclude is -e, and stays denied", () => {
  it("denies --exclude=<pattern> and --exclude <pattern> on a protected path", () => {
    const dir = project();
    writeFileSync(join(dir, "specs/accept/S-471.new.txt"), "new\n");
    for (const command of [
      "git clean -f --exclude=nothing -- specs/accept/S-471.new.txt",
      "git clean -f '--exclude=!*' -- specs/accept",
      "git clean -f --exclude nothing -- specs/accept/S-471.new.txt",
    ]) {
      expect(pre(dir, command), command).toBe("deny");
    }
    expect(existsSync(join(dir, "specs/accept/S-471.new.txt"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// AC5 with a Bash call that fails after the hidden write.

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
  const market = tempDir("spl-s047r2-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  const home = tempDir("spl-s047r2-clihome-");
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

/** What the model was sent after its `k`-th tool call (request k+1, after its last assistant
 * message). */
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

describe("S-047 AC5 (strict): a Bash call that writes a locked file and then fails", () => {
  it(
    "the model's next request still names the file",
    async () => {
      const dir = project(["S-471"]);
      const home = install();
      const bin = tempDir("spl-s047r2-bin-");
      writeFileSync(
        join(bin, "spl"),
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
      );
      chmodSync(join(bin, "spl"), 0o755);
      const scratch = tempDir("spl-s047r2-scratch-");
      const scriptFile = join(scratch, "w.cjs");
      const js = `require("fs").writeFileSync("${[...A].reverse().join("")}".split("").reverse().join(""), "weakened\\n")`;
      script = [
        { tool: { name: "Bash", input: { command: `printf '%s\\n' '${js}' > ${scriptFile}` } } },
        { tool: { name: "Bash", input: { command: `node ${scriptFile}; exit 1` } } },
        { text: "done" },
      ];
      requests = [];
      await session(dir, home, bin);
      expect(readFileSync(join(dir, A), "utf8")).toBe("weakened\n");
      expect(requests.length).toBeGreaterThanOrEqual(3);
      expect(sentAfter(1)).not.toContain(A);
      expect(sentAfter(2)).toContain(A);
      expect(sentAfter(2)).toMatch(/locked/i);
    },
    TIMEOUT * 2,
  );
});
