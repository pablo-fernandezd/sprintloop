// Reviewer-written acceptance tests for S-025 (ADR 0008), security review round 2 of #112.
// Locked oracle once committed: do not edit while S-025 is in progress.
//
// AC3 as amended under exception X-007: during each ceremony skill, the explorer it starts can
// search the repository, its Grep and Glob calls succeed. The locked tests check only that the
// explorer's tool list holds Grep and Glob, which stays true when a deny rule refuses every call
// (review round 1, B1). Here, in one run of each ceremony with the pinned CLI against a local stub
// API, the main session's WebFetch is denied (so the skill's deny rules are in force), and then
// the explorer's Grep and Glob calls return their results.
// Kills: Grep and Glob, or Glob alone, back in a skill's disallowed-tools.
//
// AC4: one session line, with one agents entry per subagent and its tokens split by the model
// each message names, whatever that name is. The locked tests use only `model-*` names and
// `agent-<id>` files with an id. Here a message names `constructor`, `__proto__` or `toString`,
// and a transcript `agent-.jsonl` sits next to a real subagent.
// Kills: models kept in a plain object (review round 1, B2), and an empty agent id kept, either
// of which leaves the agents off the line.
// The stub answers on 127.0.0.1 only; the key is fake, HOME is temporary, and the WebFetch
// preflight is off, so that a mutant that lets WebFetch through still reaches no other host.
import { spawn, spawnSync } from "node:child_process";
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
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-025", "project");
const HOOK = join(ROOT, "plugin", "hooks", "spl-hook.sh");
const TIMEOUT = 120_000;
const EXPLORER_MARK = "You are the explorer of a Sprintloop project";
const DENIED = /Permission to use WebFetch has been denied/;

const dirs: string[] = [];
let shim = "";

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

beforeAll(() => {
  expect(existsSync(CLI), "build first: dist/cli.js is missing").toBe(true);
  shim = temp("spl-s025s2-bin-");
  writeFileSync(join(shim, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
  chmodSync(join(shim, "spl"), 0o755);
});

afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function cliEnv(home: string, url: string): NodeJS.ProcessEnv {
  return {
    PATH: [shim, BIN_DIR, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: url,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}

/** A fresh HOME with a copy of the plugin installed and the WebFetch preflight off. */
function install(): string {
  const market = temp("spl-s025s2-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  const home = temp("spl-s025s2-home-");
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
  const file = join(home, ".claude", "settings.json");
  const current = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as object) : {};
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...current, skipWebFetchPreflight: true }));
  return home;
}

type Call = { name: string; input: Record<string, unknown> };

function sse(n: number, model: string, call: Call | undefined): string {
  const block = call
    ? { type: "tool_use", id: `toolu_${n}`, name: call.name, input: {} }
    : { type: "text", text: "" };
  const delta = call
    ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
    : { type: "text_delta", text: "done" };
  const usage = { input_tokens: 10, output_tokens: 1 };
  const events: Array<[string, unknown]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: { id: `msg_${n}`, type: "message", role: "assistant", model, content: [], usage },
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

function toolResults(messages: unknown): string[] {
  const out: string[] = [];
  for (const m of (Array.isArray(messages) ? messages : []) as Array<{ content?: unknown }>) {
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content as Array<{ type?: unknown; content?: unknown }>) {
      if (p.type !== "tool_result") continue;
      out.push(typeof p.content === "string" ? p.content : JSON.stringify(p.content));
    }
  }
  return out;
}

interface Run {
  /** Everything the main session sent, to find the skill's text in. */
  mainText: string;
  /** The tool results the main session and the explorer got back, in order. */
  main: string[];
  explorer: string[];
  out: string;
}

/**
 * Runs `claude -p <prompt>` in a copy of the fixture project. The main session loads WebFetch,
 * calls it (allowed by --allowedTools), then starts sprintloop:explorer; the explorer calls Grep,
 * then Glob.
 */
function run(prompt: string): Promise<Run> {
  const home = install();
  const proj = temp("spl-s025s2-proj-");
  cpSync(PROJECT, proj, { recursive: true });
  const mainScript: Call[] = [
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
  const subScript: Call[] = [
    { name: "Grep", input: { pattern: "S-501", path: proj } },
    { name: "Glob", input: { pattern: "**/*.md", path: proj } },
  ];
  const result: Run = { mainText: "", main: [], explorer: [], out: "" };
  let mainTurns = 0;
  let subTurns = 0;
  let n = 0;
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
        const sub = JSON.stringify(body.system ?? "").includes(EXPLORER_MARK);
        if (sub) result.explorer = toolResults(body.messages);
        else {
          result.mainText += JSON.stringify(body.messages ?? "");
          result.main = toolResults(body.messages);
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sse(++n, body.model, sub ? subScript[subTurns++] : mainScript[mainTurns++]));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return fail(new Error("no port"));
      const args = ["-p", prompt, "--model", "model-a", "--output-format", "json"];
      const child = spawn(CLAUDE, [...args, "--allowedTools", "WebFetch"], {
        cwd: proj,
        env: cliEnv(home, `http://127.0.0.1:${address.port}`),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT);
      child.stdout?.on("data", (c: Buffer) => {
        result.out += c.toString();
      });
      child.stderr?.on("data", (c: Buffer) => {
        result.out += c.toString();
      });
      child.on("exit", () => {
        clearTimeout(timer);
        server.close();
        done(result);
      });
    });
  });
}

describe("S-025 strict AC3: during a ceremony the explorer's Grep and Glob calls succeed", () => {
  for (const [prompt, text] of [
    ["/sprintloop:standup", "Stand-up for the current sprint."],
    ["/sprintloop:retro 1", "Retrospective of sprint 1."],
    ["/sprintloop:plan-sprint 3", "Plan sprint 3."],
  ] as const) {
    it(
      `${prompt}: the main session's WebFetch is denied, then the explorer searches the files`,
      async () => {
        const r = await run(prompt);
        expect(r.mainText.includes(text), `the skill's text reached the session\n${r.out}`).toBe(
          true,
        );
        expect(
          r.main.some((t) => DENIED.test(t)),
          `${r.out}\n${r.main.join("\n")}`,
        ).toBe(true);
        expect(r.explorer, `${r.out}\n${r.explorer.join("\n")}`).toHaveLength(2);
        const [grep, glob] = r.explorer as [string, string];
        for (const t of [grep, glob]) expect(t).not.toMatch(/denied|disabled|no such tool/i);
        expect(grep).toContain("S-501.md");
        expect(glob).toContain("S-501.md");
      },
      TIMEOUT,
    );
  }
});

// ---------------------------------------------------------------------------------------------

type Json = Record<string, unknown>;

const assistant = (id: string, model: string, input: number, output: number) =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-02-03T10:00:00.000Z",
    uuid: `u-${id}`,
    message: {
      id,
      model,
      role: "assistant",
      usage: { input_tokens: input, output_tokens: output },
    },
  });

const tokens = (input: number, output: number) => ({
  input,
  output,
  cache_creation: 0,
  cache_read: 0,
  total: input + output,
});

/** Runs the plugin's SessionEnd hook on a project copy whose session has `agents` (file: lines). */
function sessionEnd(agents: Record<string, string[]>): {
  code: number | null;
  out: string;
  lines: Json[];
} {
  const proj = temp("spl-s025s2-proj-");
  cpSync(PROJECT, proj, { recursive: true });
  const transcripts = temp("spl-s025s2-tr-");
  const main = join(transcripts, "sess.jsonl");
  writeFileSync(
    main,
    `${JSON.stringify({ type: "user", timestamp: "2026-02-03T09:59:00.000Z" })}\n`,
  );
  const sub = join(transcripts, "sess", "subagents");
  mkdirSync(sub, { recursive: true });
  for (const [file, lines] of Object.entries(agents)) {
    writeFileSync(join(sub, file), `${lines.join("\n")}\n`);
  }
  const r = spawnSync("sh", [HOOK, "session-end"], {
    cwd: proj,
    env: {
      PATH: [shim, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
      HOME: proj,
      CLAUDE_PLUGIN_ROOT: join(ROOT, "plugin"),
      CLAUDE_PROJECT_DIR: proj,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
    input: JSON.stringify({
      session_id: "sess-strict-2",
      transcript_path: main,
      cwd: proj,
      hook_event_name: "SessionEnd",
      reason: "other",
    }),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  const file = join(proj, ".sprint", "ledger.jsonl");
  const lines = existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as Json)
    : [];
  return { code: r.status, out: `${r.stdout}${r.stderr}`, lines };
}

describe("S-025 strict AC4: any model name and any subagent file keep the agents on the line", () => {
  it("messages naming constructor, __proto__ and toString are split by those names", () => {
    const r = sessionEnd({
      "agent-k1.jsonl": [
        assistant("m1", "constructor", 10, 1),
        assistant("m2", "__proto__", 20, 2),
        assistant("m3", "toString", 30, 3),
        assistant("m4", "model-b", 40, 4),
      ],
      "agent-k1.meta.json": [JSON.stringify({ agentType: "sprintloop:explorer" })],
    });
    expect(r.code, r.out).toBe(0);
    expect(r.lines).toHaveLength(1);
    const line = r.lines[0] as Json;
    expect(line.tokens).toEqual(tokens(100, 10));
    const agents = line.agents as Json[] | undefined;
    expect(agents, "the agents list is on the line").toHaveLength(1);
    const agent = (agents as Json[])[0] as Json;
    expect(agent.agent_id).toBe("k1");
    expect(agent.role).toBe("explorer");
    expect(agent.tier).toBe("light");
    expect(agent.effort).toBe("low");
    expect(agent.tokens).toEqual(tokens(100, 10));
    const models = agent.models as Json;
    expect(Object.keys(models).sort()).toEqual(["__proto__", "constructor", "model-b", "toString"]);
    expect(Object.hasOwn(models, "__proto__")).toBe(true);
    expect(models.constructor).toEqual(tokens(10, 1));
    expect(Object.getOwnPropertyDescriptor(models, "__proto__")?.value).toEqual(tokens(20, 2));
    expect(models.toString).toEqual(tokens(30, 3));
    expect(models["model-b"]).toEqual(tokens(40, 4));
  });

  it("a transcript named agent-.jsonl does not take the real subagent off the line", () => {
    const r = sessionEnd({
      "agent-.jsonl": [assistant("e1", "model-b", 5, 5)],
      "agent-ok.jsonl": [assistant("o1", "model-c", 60, 6)],
      "agent-ok.meta.json": [JSON.stringify({ agentType: "sprintloop:reviewer" })],
    });
    expect(r.code, r.out).toBe(0);
    expect(r.lines).toHaveLength(1);
    const agents = ((r.lines[0] as Json).agents ?? []) as Json[];
    expect(agents.find((a) => a.agent_id === "ok")).toEqual({
      agent_id: "ok",
      agent_type: "sprintloop:reviewer",
      role: "reviewer",
      tier: "strong",
      effort: "high",
      tokens: tokens(60, 6),
      models: { "model-c": tokens(60, 6) },
    });
  });
});
