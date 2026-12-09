// Reviewer-written acceptance tests for S-025 (ADR 0008), review round 2 of #112.
// Locked oracle once committed: do not edit while S-025 is in progress.
//
// AC3 (as amended under X-007). The pinned CLI runs each ceremony against a local stub API with a
// fake key and a fresh HOME. In one run the main session calls WebFetch, which --allowedTools
// allows (the ceremony denies it), then starts sprintloop:explorer, which calls Grep and Glob.
// Both explorer calls must succeed while the ceremony's deny rules are in force.
//
// AC4. The plugin's SessionEnd hook on a copy of tests/fixtures/locked/S-025/transcript with one
// more subagent whose messages name models that are built-in property names, and with a subagent
// file that names no id. The one session line keeps every model's tokens and every other
// subagent, and matches the published ledger schema.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-025");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const NODE_DIR = dirname(process.execPath);
/** The plugin root placeholder of hooks.json, spelled so that it is not a template string. */
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
const TIMEOUT = 120_000;
const EXPLORER_MARK = "You are the explorer of a Sprintloop project";

type Json = Record<string, unknown>;

const dirs: string[] = [];
let shimDir = "";

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

beforeAll(() => {
  expect(existsSync(CLI), "build first: dist/cli.js is missing").toBe(true);
  shimDir = tempDir("spl-s025s2-bin-");
  writeFileSync(join(shimDir, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
  chmodSync(join(shimDir, "spl"), 0o755);
});

afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const dir = tempDir("spl-s025s2-proj-");
  cpSync(join(FIXTURES, "project"), dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------------------------------------
// AC3: the explorer a ceremony starts can search, while the ceremony denies the web tools.

function cliEnv(home: string, apiUrl: string): NodeJS.ProcessEnv {
  return {
    PATH: [shimDir, BIN_DIR, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmpdir(),
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: apiUrl,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}

function install(): string {
  const market = tempDir("spl-s025s2-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  const home = tempDir("spl-s025s2-home-");
  for (const args of [
    ["plugin", "marketplace", "add", market],
    ["plugin", "install", "sprintloop@sprintloop"],
  ]) {
    const r = spawnSync(CLAUDE, args, {
      cwd: home,
      env: cliEnv(home, "http://127.0.0.1:9"),
      encoding: "utf8",
      timeout: TIMEOUT,
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  }
  return home;
}

interface ToolCall {
  name: string;
  input: Json;
}

interface ToolResult {
  text: string;
  error: boolean;
}

function sse(n: number, model: string, call: ToolCall | undefined): string {
  const block = call
    ? { type: "tool_use", id: `toolu_s2_${n}`, name: call.name, input: {} }
    : { type: "text", text: "" };
  const delta = call
    ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
    : { type: "text_delta", text: "done" };
  const events: Array<[string, Json]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: `msg_s2_${n}`,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
    ],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: block }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

function toolResults(messages: unknown): ToolResult[] {
  const out: ToolResult[] = [];
  for (const m of (Array.isArray(messages) ? messages : []) as Array<{ content?: unknown }>) {
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content as Array<{ type?: unknown; content?: unknown; is_error?: unknown }>) {
      if (p.type !== "tool_result") continue;
      const text = typeof p.content === "string" ? p.content : JSON.stringify(p.content);
      out.push({ text, error: p.is_error === true });
    }
  }
  return out;
}

/** Runs `prompt` in a copy of the fixture project; the tool results main and explorer got. */
function ceremony(prompt: string): Promise<{ main: ToolResult[]; sub: ToolResult[]; out: string }> {
  const home = install();
  const dir = project();
  const main: ToolCall[] = [
    { name: "ToolSearch", input: { query: "select:WebFetch" } },
    { name: "WebFetch", input: { url: "http://127.0.0.1:9/page", prompt: "Summarise the page." } },
    {
      name: "Agent",
      input: {
        description: "find the story",
        prompt: "Where is S-501?",
        subagent_type: "sprintloop:explorer",
        run_in_background: false,
      },
    },
  ];
  const sub: ToolCall[] = [
    { name: "Grep", input: { pattern: "S-501", path: dir } },
    { name: "Glob", input: { pattern: "**/*.md", path: dir } },
  ];
  let mainTurn = 0;
  let subTurn = 0;
  let n = 0;
  let mainResults: ToolResult[] = [];
  let subResults: ToolResult[] = [];
  return new Promise((done, fail) => {
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (c: Buffer) => {
        data += c.toString();
      });
      req.on("end", () => {
        if (!(req.url ?? "").startsWith("/v1/messages") || (req.url ?? "").includes("count")) {
          res.writeHead(404).end("{}");
          return;
        }
        const body = JSON.parse(data) as { model: string; system?: unknown; messages?: unknown };
        const isSub = JSON.stringify(body.system ?? "").includes(EXPLORER_MARK);
        if (isSub) subResults = toolResults(body.messages);
        else mainResults = toolResults(body.messages);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sse(++n, body.model, isSub ? sub[subTurn++] : main[mainTurn++]));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return fail(new Error("no port"));
      let out = "";
      const child = spawn(
        CLAUDE,
        [
          "-p",
          prompt,
          "--model",
          "model-a",
          "--output-format",
          "json",
          "--allowedTools",
          "WebFetch",
        ],
        {
          cwd: dir,
          env: cliEnv(home, `http://127.0.0.1:${address.port}`),
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT);
      child.stdout?.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.stderr?.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.on("exit", () => {
        clearTimeout(timer);
        server.close();
        done({ main: mainResults, sub: subResults, out });
      });
    });
  });
}

describe("S-025 strict AC3: during a ceremony the explorer's Grep and Glob calls succeed", () => {
  for (const prompt of [
    "/sprintloop:standup",
    "/sprintloop:retro 1",
    "/sprintloop:plan-sprint 3",
  ]) {
    it(
      `${prompt}: WebFetch is denied to the main session, and the explorer's searches succeed`,
      async () => {
        const r = await ceremony(prompt);
        const shown = `${r.out}\nmain: ${JSON.stringify(r.main)}\nexplorer: ${JSON.stringify(r.sub)}`;
        expect(
          r.main.some((t) => /Permission to use WebFetch has been denied/.test(t.text)),
          `the ceremony's deny rules are in force: ${shown}`,
        ).toBe(true);
        expect(r.sub, shown).toHaveLength(2);
        const [grep, glob] = r.sub as [ToolResult, ToolResult];
        for (const [tool, result] of [
          ["Grep", grep],
          ["Glob", glob],
        ] as const) {
          expect(result.error, `${tool}: ${result.text}`).toBe(false);
          expect(result.text, tool).not.toMatch(/denied/i);
        }
        expect(grep.text).toContain("S-501.md");
        expect(glob.text).toContain("S-501.md");
      },
      TIMEOUT,
    );
  }
});

// ---------------------------------------------------------------------------------------------
// AC4: the session line keeps every model a subagent names, and every other subagent.

const tokens = (input: number, output: number) => ({
  input,
  output,
  cache_creation: 0,
  cache_read: 0,
  total: input + output,
});

/** Writes `agent-<id>.jsonl` (and its meta file when `type` is given), one message per model. */
function subagent(transcripts: string, id: string, type: string | null, models: string[]): void {
  const folder = join(transcripts, "sess-main", "subagents");
  const lines = models.map((model, i) =>
    JSON.stringify({
      type: "assistant",
      uuid: `u-s2-${id}-${i}`,
      message: {
        id: `m-s2-${id}-${i}`,
        model,
        role: "assistant",
        usage: { input_tokens: 10 * (i + 1), output_tokens: i + 1 },
      },
    }),
  );
  writeFileSync(join(folder, `agent-${id}.jsonl`), `${lines.join("\n")}\n`);
  if (type !== null) {
    writeFileSync(join(folder, `agent-${id}.meta.json`), JSON.stringify({ agentType: type }));
  }
}

/** Runs the SessionEnd hook of hooks.json on `transcripts`; returns the ledger's lines. */
function sessionEnd(dir: string, transcripts: string): { code: number | null; lines: Json[] } {
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, Array<{ hooks: Array<{ command: string; args?: string[] }> }>>;
  };
  const hook = config.hooks.SessionEnd?.[0]?.hooks[0] as { command: string; args?: string[] };
  const pluginRoot = join(ROOT, "plugin");
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const r = spawnSync(sub(hook.command), (hook.args ?? []).map(sub), {
    cwd: dir,
    env: {
      PATH: [shimDir, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: dir,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: dir,
    },
    input: JSON.stringify({
      session_id: "sess-strict-2",
      transcript_path: join(transcripts, "sess-main.jsonl"),
      cwd: dir,
      hook_event_name: "SessionEnd",
      reason: "other",
    }),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  const file = join(dir, ".sprint", "ledger.jsonl");
  const lines = existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as Json)
    : [];
  expect(r.status, r.stderr).toBe(0);
  return { code: r.status, lines };
}

function ledgerCheck(dir: string): void {
  const r = spawnSync(process.execPath, [CLI, "ledger", "check"], {
    cwd: dir,
    env: { PATH: [NODE_DIR, "/usr/bin", "/bin"].join(delimiter), HOME: dir },
    encoding: "utf8",
  });
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
}

const FIXTURE_AGENTS = ["a1", "b2", "c3", "d4", "e5"];

describe("S-025 strict AC4: subagent data never costs the session line its agents", () => {
  it("models named like built-in properties are ordinary models, each with its own tokens", () => {
    const dir = project();
    const transcripts = tempDir("spl-s025s2-tr-");
    cpSync(join(FIXTURES, "transcript"), transcripts, { recursive: true });
    const names = ["constructor", "__proto__", "toString", "hasOwnProperty"];
    subagent(transcripts, "x9", "sprintloop:explorer", names);
    const { lines } = sessionEnd(dir, transcripts);
    expect(lines).toHaveLength(1);
    const line = lines[0] as Json;
    expect(line.story).toBe("S-501");
    const agents = (line.agents ?? []) as Json[];
    expect(agents.map((a) => a.agent_id).sort()).toEqual([...FIXTURE_AGENTS, "x9"]);
    const x9 = agents.find((a) => a.agent_id === "x9") as Json;
    expect([x9.role, x9.tier, x9.effort]).toEqual(["explorer", "light", "low"]);
    expect(x9.tokens).toEqual(tokens(100, 10));
    const models = Object.entries(x9.models as Json).sort(([a], [b]) => a.localeCompare(b));
    expect(models).toEqual(
      names
        .map((name, i) => [name, tokens(10 * (i + 1), i + 1)] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    expect(({} as Json).total).toBeUndefined();
    ledgerCheck(dir);
  });

  it("a subagent file that names no id does not cost the other subagents their entries", () => {
    const dir = project();
    const transcripts = tempDir("spl-s025s2-tr-");
    cpSync(join(FIXTURES, "transcript"), transcripts, { recursive: true });
    subagent(transcripts, "", "sprintloop:explorer", ["model-b"]);
    const { lines } = sessionEnd(dir, transcripts);
    expect(lines).toHaveLength(1);
    const agents = ((lines[0] as Json).agents ?? []) as Json[];
    const ids = agents.map((a) => a.agent_id);
    for (const id of FIXTURE_AGENTS) expect(ids, id).toContain(id);
    for (const id of ids) expect(typeof id === "string" && id !== "", String(id)).toBe(true);
    ledgerCheck(dir);
  });
});
