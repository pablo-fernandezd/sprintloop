// Acceptance tests for S-025: model and effort per role, and tokens per role.
// Locked oracle: do not edit while S-025 is in progress.
//
// AC1, AC2. The PreToolUse hook is run as plugin/hooks/hooks.json declares it, with the documented
// stdin, on a copy of tests/fixtures/locked/S-025/project, whose `roles` gives:
//   explorer light/low, reviewer strong/high, refiner standard/inherit, implementer inherit/medium,
//   test-author no entry.
// Models are placeholders (`model-b`, ...): the hook passes the variable's value through. Only the
// end-to-end cases use real values, the pinned CLI's own Agent-tool aliases, read at run time from
// its bundled `sdk-tools.d.ts`, so that no model name is written in this file.
//
// AC3. The ceremony skills' front matter and text, and runs of the pinned CLI against a local stub
// API: during the skill, a WebFetch call that --allowedTools allows is denied to the main session
// (the pinned CLI applies a skill's disallowed-tools as deny rules; its main session has no Grep
// or Glob tool), and the explorer the skill starts has Grep and Glob. The deny rules reach the
// subagents too, so the explorer has no web tools during a ceremony.
//
// AC4. The SessionEnd hook on a copy of tests/fixtures/locked/S-025/transcript: a main transcript
// and five subagents (a1 sprintloop:explorer, b2 sprintloop:reviewer, c3 general-purpose, d4 with no
// meta file and a truncated last line, workflows/run1/e5 bare `explorer`), plus `notes.jsonl`,
// which is not a subagent transcript.
//
// AC5. `spl report` on ledgers written by the tests.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const BIN_DIR = join(ROOT, "node_modules", ".bin");
const CLAUDE = join(BIN_DIR, "claude");
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-025");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const NODE_DIR = dirname(process.execPath);
const TIMEOUT = 120_000;
const PLACEHOLDER = "${CLAUDE_PLUGIN_ROOT}";

const dirs: string[] = [];
let shimDir = "";

beforeAll(() => {
  expect(existsSync(CLI), "build first: dist/cli.js is missing").toBe(true);
  shimDir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s025-bin-")));
  writeFileSync(join(shimDir, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
  chmodSync(join(shimDir, "spl"), 0o755);
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

type Json = Record<string, unknown>;

/** A copy of the fixture project, with `roles` replaced when `roles` is given. */
function project(roles?: string): string {
  const dir = tempDir("spl-s025-proj-");
  cpSync(join(FIXTURES, "project"), dir, { recursive: true });
  if (roles !== undefined) {
    const file = join(dir, ".sprint", "workflow.yaml");
    const text = readFileSync(file, "utf8");
    writeFileSync(file, `${text.slice(0, text.indexOf("roles:"))}${roles}`);
  }
  return dir;
}

/** The PreToolUse command hook of hooks.json, run as Claude Code would. */
function preToolUse(dir: string, tool: string, toolInput: Json, vars: Json = {}) {
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, Array<{ matcher?: string; hooks: Array<Json> }>>;
  };
  const hooks = (config.hooks.PreToolUse ?? [])
    .filter((e) => {
      const m = e.matcher;
      if (m === undefined || m === "" || m === "*") return true;
      return new RegExp(`^(?:${m})$`).test(tool);
    })
    .flatMap((e) => e.hooks)
    .filter((h) => h.type === "command");
  expect(hooks.length, "PreToolUse command hooks").toBe(1);
  const hook = hooks[0] as { command: string; args?: string[] };
  const pluginRoot = join(ROOT, "plugin");
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const [file, args] =
    hook.args !== undefined
      ? [sub(hook.command), hook.args.map(sub)]
      : ["bash", ["-c", sub(hook.command)]];
  const input = {
    session_id: "fixture-session",
    transcript_path: join(dir, "transcript.jsonl"),
    cwd: dir,
    hook_event_name: "PreToolUse",
    tool_name: tool,
    tool_input: toolInput,
    tool_use_id: "toolu_fixture",
  };
  const r = spawnSync(file, args, {
    cwd: dir,
    env: {
      PATH: [shimDir, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: dir,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: dir,
      ...(vars as Record<string, string>),
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  const out = (r.stdout ?? "").trim();
  const json = out === "" ? undefined : (JSON.parse(out) as { hookSpecificOutput?: Json });
  return { code: r.status, out, stderr: r.stderr ?? "", answer: json?.hookSpecificOutput };
}

/** Asserts the hook rewrote the call to exactly `expected`, granting nothing. */
function expectRewrite(r: ReturnType<typeof preToolUse>, expected: Json) {
  expect(r.code, r.stderr).toBe(0);
  expect(r.answer, r.out).toBeDefined();
  expect(r.answer?.hookEventName).toBe("PreToolUse");
  expect(r.answer?.permissionDecision).toBeUndefined();
  expect(r.answer?.updatedInput).toEqual(expected);
}

function expectSilent(r: ReturnType<typeof preToolUse>) {
  expect(r.code, r.stderr).toBe(0);
  expect(r.out).toBe("");
}

function expectDenied(r: ReturnType<typeof preToolUse>, mention: RegExp) {
  expect(r.code).toBe(2);
  expect(r.answer?.permissionDecision).toBe("deny");
  expect(String(r.answer?.permissionDecisionReason)).toMatch(mention);
  expect(r.answer?.updatedInput).toBeUndefined();
}

const call = (type: string, extra: Json = {}): Json => ({
  description: "find the thing",
  prompt: "Where is the thing defined?",
  subagent_type: type,
  ...extra,
});

const ALL_VARS = {
  SPRINTLOOP_MODEL_LIGHT: "model-b",
  SPRINTLOOP_MODEL_STANDARD: "model-e",
  SPRINTLOOP_MODEL_STRONG: "model-c",
};

function spl(dir: string, ...args: string[]) {
  const r = spawnSync("node", [CLI, ...args], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** The pinned CLI's model aliases for the Agent tool, read from its bundled type definitions. */
function cliAliases(): string[] {
  const types = join(ROOT, "node_modules", "@anthropic-ai", "claude-code", "sdk-tools.d.ts");
  const text = readFileSync(types, "utf8");
  const start = text.indexOf("export interface AgentInput");
  const block = text.slice(start, text.indexOf("\n}", start));
  const line = /\n\s*model\?: ([^;]+);/.exec(block)?.[1] ?? "";
  return [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string);
}

// ---------------------------------------------------------------------------------------------

describe("S-025 AC1: the PreToolUse hook routes a plugin role's Agent call", () => {
  it("explorer gets the light model and low effort, reviewer the strong model and high effort", () => {
    const dir = project();
    const explorer = call("sprintloop:explorer");
    expectRewrite(preToolUse(dir, "Agent", explorer, ALL_VARS), {
      ...explorer,
      model: "model-b",
      effort: "low",
    });
    const reviewer = call("sprintloop:reviewer", { run_in_background: false });
    expectRewrite(preToolUse(dir, "Agent", reviewer, ALL_VARS), {
      ...reviewer,
      model: "model-c",
      effort: "high",
    });
    expectRewrite(preToolUse(dir, "Agent", explorer, { SPRINTLOOP_MODEL_LIGHT: "model-f[1m]" }), {
      ...explorer,
      model: "model-f[1m]",
      effort: "low",
    });
  });

  it("a role named without the plugin prefix, and the Task tool, are routed too", () => {
    const dir = project();
    const bare = call("explorer");
    expectRewrite(preToolUse(dir, "Agent", bare, ALL_VARS), {
      ...bare,
      model: "model-b",
      effort: "low",
    });
    const task = call("sprintloop:reviewer");
    expectRewrite(preToolUse(dir, "Task", task, ALL_VARS), {
      ...task,
      model: "model-c",
      effort: "high",
    });
  });

  it("the role's mapping replaces a model and effort the call gave", () => {
    const dir = project();
    const given = call("sprintloop:explorer", { model: "model-z", effort: "max" });
    expectRewrite(preToolUse(dir, "Agent", given, ALL_VARS), {
      ...given,
      model: "model-b",
      effort: "low",
    });
  });

  it("an inherit effort keeps the call's effort; a tier with no variable keeps the call's model", () => {
    const dir = project();
    const refiner = call("sprintloop:refiner", { effort: "max" });
    expectRewrite(preToolUse(dir, "Agent", refiner, ALL_VARS), { ...refiner, model: "model-e" });
    expectSilent(preToolUse(dir, "Agent", refiner, { SPRINTLOOP_MODEL_LIGHT: "model-b" }));
    const reviewer = call("sprintloop:reviewer", { model: "model-z" });
    expectRewrite(preToolUse(dir, "Agent", reviewer, { SPRINTLOOP_MODEL_LIGHT: "model-b" }), {
      ...reviewer,
      effort: "high",
    });
    expectRewrite(preToolUse(dir, "Agent", call("sprintloop:explorer"), {}), {
      ...call("sprintloop:explorer"),
      effort: "low",
    });
  });

  it("an inherit tier keeps the call's model whatever the variables say", () => {
    const dir = project();
    for (const given of [
      call("sprintloop:implementer"),
      call("implementer", { model: "model-z" }),
    ]) {
      expectRewrite(preToolUse(dir, "Agent", given, ALL_VARS), { ...given, effort: "medium" });
    }
  });

  it("a role with no entry, or a workflow with no roles, leaves the call unchanged", () => {
    expectSilent(preToolUse(project(), "Agent", call("sprintloop:test-author"), ALL_VARS));
    const none = project("");
    for (const role of ["explorer", "reviewer", "implementer"]) {
      expectSilent(preToolUse(none, "Agent", call(`sprintloop:${role}`), ALL_VARS));
    }
    const noWorkflow = project();
    rmSync(join(noWorkflow, ".sprint", "workflow.yaml"));
    expectSilent(preToolUse(noWorkflow, "Agent", call("sprintloop:explorer"), ALL_VARS));
  });

  it("other agents and other tools get no updatedInput", () => {
    const dir = project();
    for (const type of [
      "general-purpose",
      "other:explorer",
      "sprintloop:explorers",
      "Sprintloop:explorer",
      "sprintloop:",
    ]) {
      expectSilent(preToolUse(dir, "Agent", call(type), ALL_VARS));
    }
    expectSilent(preToolUse(dir, "Agent", { description: "d", prompt: "p" }, ALL_VARS));
    expectSilent(
      preToolUse(dir, "Read", { file_path: join(dir, "x"), subagent_type: "explorer" }, ALL_VARS),
    );
    expectSilent(preToolUse(dir, "Skill", call("sprintloop:explorer"), ALL_VARS));
  });

  it("the defaults stay inherit: the repository's roles and the plugin's agents set no model or effort", () => {
    const workflow = parse(readFileSync(join(ROOT, ".sprint", "workflow.yaml"), "utf8")) as {
      roles?: Record<string, { tier?: string; effort?: string }>;
    };
    const roles = ["refiner", "test-author", "implementer", "reviewer", "explorer"];
    expect(Object.keys(workflow.roles ?? {}).sort()).toEqual([...roles].sort());
    for (const role of roles) {
      expect(workflow.roles?.[role], role).toEqual({ tier: "inherit", effort: "inherit" });
      const text = readFileSync(join(ROOT, "plugin", "agents", `${role}.md`), "utf8");
      const front = parse(/^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "") as Json;
      expect(front.model, role).toBe("inherit");
      expect(front.effort, role).toBeUndefined();
    }
    const template = readFileSync(join(ROOT, "templates", "sprint", "workflow.yaml"), "utf8");
    expect(template).toBe(readFileSync(join(ROOT, ".sprint", "workflow.yaml"), "utf8"));
    expectSilent(preToolUse(ROOT, "Agent", call("sprintloop:explorer"), ALL_VARS));
  });
});

describe("S-025 AC2: fail closed, and no model name committed", () => {
  const bad: Array<[string, string]> = [
    ["an unknown role", "roles:\n  explorr: { tier: light, effort: low }\n"],
    ["an unknown tier", "roles:\n  explorer: { tier: model-x, effort: low }\n"],
    ["an unknown effort", "roles:\n  explorer: { tier: light, effort: lowest }\n"],
    ["a model in a role", "roles:\n  explorer: { tier: light, effort: low, model: model-x }\n"],
    ["roles that are not a mapping", "roles: [explorer]\n"],
  ];
  for (const [what, roles] of bad) {
    it(`${what}: spl validate fails naming roles, and the hook denies a role's call`, () => {
      const dir = project(roles);
      const r = spl(dir, "validate");
      expect(r.status, r.stdout).not.toBe(0);
      expect(`${r.stdout}${r.stderr}`).toMatch(/roles/);
      for (const type of ["sprintloop:explorer", "reviewer"]) {
        expectDenied(preToolUse(dir, "Agent", call(type), ALL_VARS), /roles/);
      }
      expectSilent(preToolUse(dir, "Agent", call("general-purpose"), ALL_VARS));
    });
  }

  it("spl validate passes on the fixture's valid roles", () => {
    const r = spl(project(), "validate");
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  });

  const values = ["model b", "model-b;id", "-model", "model/b", "x".repeat(101), "model\nb"];
  for (const value of values) {
    it(`a variable holding ${JSON.stringify(value.slice(0, 12))} denies the call and names it`, () => {
      const dir = project();
      const r = preToolUse(dir, "Agent", call("sprintloop:explorer"), {
        SPRINTLOOP_MODEL_LIGHT: value,
      });
      expectDenied(r, /SPRINTLOOP_MODEL_LIGHT/);
      expect(r.stderr).toMatch(/SPRINTLOOP_MODEL_LIGHT/);
      const strong = preToolUse(dir, "Agent", call("sprintloop:reviewer"), {
        SPRINTLOOP_MODEL_STRONG: value,
      });
      expectDenied(strong, /SPRINTLOOP_MODEL_STRONG/);
    });
  }

  it("a variable of 100 plain characters is a model identifier", () => {
    const value = `m${"0".repeat(99)}`;
    expectRewrite(
      preToolUse(project(), "Agent", call("sprintloop:explorer"), {
        SPRINTLOOP_MODEL_LIGHT: value,
      }),
      { ...call("sprintloop:explorer"), model: value, effort: "low" },
    );
  });

  it("the tier's model comes only from its variable, never from a committed file", () => {
    const dir = project();
    writeFileSync(
      join(dir, ".sprint", "models.yaml"),
      "light: model-q\nSPRINTLOOP_MODEL_LIGHT: model-q\n",
    );
    mkdirSync(join(dir, ".claude"));
    writeFileSync(
      join(dir, ".claude", "settings.json"),
      JSON.stringify({ env: { SPRINTLOOP_MODEL_LIGHT: "model-q" } }),
    );
    expectRewrite(preToolUse(dir, "Agent", call("sprintloop:explorer"), {}), {
      ...call("sprintloop:explorer"),
      effort: "low",
    });
  });

  it("no tracked file names a model alias of the pinned CLI", () => {
    const aliases = cliAliases();
    expect(aliases.length).toBeGreaterThanOrEqual(2);
    const files = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
      .stdout.split("\0")
      .filter((f) => f !== "" && existsSync(join(ROOT, f)));
    expect(files.length).toBeGreaterThan(100);
    const found: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(ROOT, file), "utf8").toLowerCase();
      for (const alias of aliases) if (text.includes(alias.toLowerCase())) found.push(file);
    }
    expect(found).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

const CEREMONIES = ["plan-sprint", "retro", "standup"];
const SEARCH_TOOLS = ["Grep", "Glob", "WebSearch", "WebFetch"];

function skill(name: string): { front: Json; body: string } {
  const text = readFileSync(join(ROOT, "plugin", "skills", name, "SKILL.md"), "utf8");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  return { front: parse(match?.[1] ?? "") as Json, body: match?.[2] ?? "" };
}

const toolNames = (value: unknown) =>
  String(value ?? "")
    .split(/[\s,]+/)
    .filter((t) => t !== "");

describe("S-025 AC3: ceremony skills delegate searches to the explorer", () => {
  for (const name of CEREMONIES) {
    it(`${name}: no search tools in the main session, and a step that uses sprintloop:explorer`, () => {
      const { front, body } = skill(name);
      const denied = toolNames(front["disallowed-tools"]);
      for (const tool of ["WebSearch", "WebFetch"]) {
        expect(denied, `${name} disallows ${tool}`).toContain(tool);
      }
      expect(denied).not.toContain("Agent");
      expect(denied).not.toContain("Task");
      expect(toolNames(front["allowed-tools"]).filter((t) => SEARCH_TOOLS.includes(t))).toEqual([]);
      const steps = body.split("\n").filter((l) => /^\d+\.\s/.test(l));
      const delegating = steps.filter((s) => s.includes("`sprintloop:explorer`"));
      expect(delegating.length, `${name}: a step names the explorer`).toBeGreaterThan(0);
      expect(steps.indexOf(delegating[0] as string), `${name}: it gathers first`).toBeLessThan(2);
    });
  }

  it("the explorer keeps its search tools", () => {
    const text = readFileSync(join(ROOT, "plugin", "agents", "explorer.md"), "utf8");
    const front = parse(/^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "") as Json;
    const tools = toolNames(front.tools);
    const denied = toolNames(front.disallowedTools);
    for (const tool of SEARCH_TOOLS) {
      expect(tools).toContain(tool);
      expect(denied).not.toContain(tool);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// End to end: the pinned CLI with a copy of the plugin installed, against a local stub API.

const EXPLORER_MARK = "You are the explorer of a Sprintloop project";

interface Request {
  model: string;
  effort: unknown;
  tools: string[];
  sub: boolean;
}

/** `text` with every model name the pinned CLI may resolve an alias to hidden. */
function redact(text: string): string {
  let out = text;
  for (const alias of cliAliases()) {
    out = out.replace(new RegExp(`[\\w.-]*${alias}[\\w.\\[\\]-]*`, "gi"), "<model>");
  }
  return out;
}

function cliEnv(home: string, apiUrl: string): NodeJS.ProcessEnv {
  return {
    PATH: [shimDir, BIN_DIR, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-key",
    ANTHROPIC_BASE_URL: apiUrl,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}

/** A fresh HOME with the marketplace copy installed and `env` in the user settings. */
function install(env: Record<string, string> = {}): string {
  const market = tempDir("spl-s025-market-");
  cpSync(join(ROOT, ".claude-plugin"), join(market, ".claude-plugin"), { recursive: true });
  cpSync(join(ROOT, "plugin"), join(market, "plugin"), { recursive: true });
  const home = tempDir("spl-s025-home-");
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
    expect(r.status, redact(`${r.stdout}${r.stderr}`)).toBe(0);
  }
  const file = join(home, ".claude", "settings.json");
  const current = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Json) : {};
  writeFileSync(file, JSON.stringify({ ...current, env }, null, 2));
  return home;
}

/** One model turn as server-sent events; the message names `model`, as the API does. */
function sse(n: number, model: string, block: Json, delta: Json, stop: string): string {
  const events: Array<[string, Json]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: `msg_${n}`,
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
        delta: { stop_reason: stop, stop_sequence: null },
        usage: { output_tokens: 2 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

interface ToolCall {
  name: string;
  input: Json;
}

const EXPLORE: ToolCall = {
  name: "Agent",
  input: {
    description: "find the thing",
    prompt: "Where is the thing defined?",
    subagent_type: "sprintloop:explorer",
    run_in_background: false,
  },
};

interface Run {
  requests: Request[];
  /** The text of every tool result the main session sent back, in order. */
  results: string[];
  out: string;
}

/**
 * Runs `claude -p <prompt> --model model-a` in `cwd` against a stub API. The main session's
 * requests are answered with the `script` tool calls in order, then with text; the explorer's
 * with text. Each request's model, effort and tool names are kept.
 */
function run(
  home: string,
  cwd: string,
  prompt: string,
  script: ToolCall[] = [EXPLORE],
  args: string[] = [],
): Promise<Run> {
  return new Promise((done, fail) => {
    const requests: Request[] = [];
    let results: string[] = [];
    let mainTurns = 0;
    let out = "";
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
        const body = JSON.parse(data) as {
          model: string;
          system?: unknown;
          tools?: Array<{ name?: string }>;
          output_config?: { effort?: unknown };
          messages?: Array<{ content?: unknown }>;
        };
        const sub = JSON.stringify(body.system ?? "").includes(EXPLORER_MARK);
        requests.push({
          model: body.model,
          effort: body.output_config?.effort,
          tools: (body.tools ?? []).map((t) => String(t.name)),
          sub,
        });
        res.writeHead(200, { "content-type": "text/event-stream" });
        const step = sub ? undefined : script[mainTurns++];
        if (!sub) {
          results = [];
          for (const m of body.messages ?? []) {
            if (!Array.isArray(m.content)) continue;
            for (const part of m.content as Array<{ type?: unknown; content?: unknown }>) {
              if (part.type !== "tool_result") continue;
              results.push(
                typeof part.content === "string" ? part.content : JSON.stringify(part.content),
              );
            }
          }
        }
        if (step) {
          res.end(
            sse(
              requests.length,
              body.model,
              { type: "tool_use", id: `toolu_${requests.length}`, name: step.name, input: {} },
              { type: "input_json_delta", partial_json: JSON.stringify(step.input) },
              "tool_use",
            ),
          );
          return;
        }
        res.end(
          sse(
            requests.length,
            body.model,
            { type: "text", text: "" },
            { type: "text_delta", text: sub ? "Answer: here" : "done" },
            "end_turn",
          ),
        );
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") return fail(new Error("no port"));
      const child = spawn(
        CLAUDE,
        ["-p", prompt, "--model", "model-a", "--output-format", "json", ...args],
        {
          cwd,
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
        done({ requests, results, out: redact(out) });
      });
    });
  });
}

function ledger(dir: string): Json[] {
  const file = join(dir, ".sprint", "ledger.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Json);
}

const FETCH: ToolCall[] = [
  { name: "ToolSearch", input: { query: "select:WebFetch" } },
  { name: "WebFetch", input: { url: "http://127.0.0.1:9/page", prompt: "Summarise the page." } },
  EXPLORE,
];
const DENIED = /Permission to use WebFetch has been denied/;

describe("S-025 end to end with the pinned CLI", () => {
  it(
    "the explorer's request carries the tier's model and the role's effort; without the variable it inherits",
    async () => {
      const [first, second] = cliAliases();
      const routed = await run(
        install({ SPRINTLOOP_MODEL_LIGHT: first as string }),
        project(),
        "go",
      );
      const main = routed.requests.filter((r) => !r.sub);
      const sub = routed.requests.filter((r) => r.sub);
      expect(sub.length, routed.out).toBeGreaterThan(0);
      expect(main.length).toBeGreaterThan(1);
      expect(main.every((r) => r.model === "model-a")).toBe(true);
      expect(sub.every((r) => r.model !== "model-a" && r.effort === "low")).toBe(true);

      const other = await run(
        install({ SPRINTLOOP_MODEL_LIGHT: second as string }),
        project(),
        "go",
      );
      const otherSub = other.requests.filter((r) => r.sub);
      expect(otherSub.length, other.out).toBeGreaterThan(0);
      expect(otherSub.every((r) => r.model !== "model-a" && r.model !== sub[0]?.model)).toBe(true);

      const inherit = project("roles:\n  explorer: { tier: light, effort: inherit }\n");
      const plain = await run(install(), inherit, "go");
      const plainMain = plain.requests.filter((r) => !r.sub);
      const plainSub = plain.requests.filter((r) => r.sub);
      expect(plainSub.length, plain.out).toBeGreaterThan(0);
      for (const r of plainSub) {
        expect(r.model).toBe("model-a");
        expect(r.effort).toEqual(plainMain[0]?.effort);
      }
    },
    TIMEOUT * 4,
  );

  it(
    "SessionEnd records the routed explorer on the session line: role, tier, effort and the model it used",
    async () => {
      const [first] = cliAliases();
      const dir = project();
      const r = await run(install({ SPRINTLOOP_MODEL_LIGHT: first as string }), dir, "go");
      const sub = r.requests.filter((q) => q.sub);
      expect(sub.length, r.out).toBe(1);
      const lines = ledger(dir);
      expect(lines.length, r.out).toBe(1);
      const line = lines[0] as Json;
      expect(line.story).toBe("S-501");
      const agents = line.agents as Json[];
      expect(agents).toHaveLength(1);
      const agent = agents[0] as Json;
      expect(agent.agent_type).toBe("sprintloop:explorer");
      expect(agent.role).toBe("explorer");
      expect(agent.tier).toBe("light");
      expect(agent.effort).toBe("low");
      const models = agent.models as Record<string, Json>;
      const names = Object.keys(models);
      expect(names.length === 1 && names[0] === sub[0]?.model, "the model it used").toBe(true);
      const total = (agent.tokens as Json).total as number;
      expect(total).toBeGreaterThan(0);
      expect(Object.values(models)[0]?.total).toBe(total);
      expect((line.tokens as Json).total as number).toBeGreaterThan(total);
    },
    TIMEOUT * 2,
  );

  for (const prompt of [
    "/sprintloop:standup",
    "/sprintloop:retro 1",
    "/sprintloop:plan-sprint 3",
  ]) {
    it(
      `${prompt}: WebFetch is denied to the main session though allowed, and the explorer it starts has Grep and Glob`,
      async () => {
        const r = await run(install(), project(), prompt, FETCH, ["--allowedTools", "WebFetch"]);
        const sub = r.requests.filter((q) => q.sub);
        expect(
          r.results.some((t) => DENIED.test(t)),
          `${r.out}\n${r.results.join("\n")}`,
        ).toBe(true);
        expect(sub.length, r.out).toBeGreaterThan(0);
        for (const tool of ["Grep", "Glob"]) {
          expect(sub[0]?.tools, `the explorer lacks ${tool}`).toContain(tool);
        }
      },
      TIMEOUT,
    );
  }

  it(
    "self-check: without a ceremony skill the same WebFetch call is not denied",
    async () => {
      const home = install();
      const file = join(home, ".claude", "settings.json");
      const settings = JSON.parse(readFileSync(file, "utf8")) as Json;
      writeFileSync(file, JSON.stringify({ ...settings, skipWebFetchPreflight: true }, null, 2));
      const r = await run(home, project(), "go", FETCH, ["--allowedTools", "WebFetch"]);
      expect(r.results.length, r.out).toBeGreaterThan(1);
      expect(
        r.results.some((t) => DENIED.test(t)),
        r.results.join("\n"),
      ).toBe(false);
    },
    TIMEOUT,
  );
});

// ---------------------------------------------------------------------------------------------

/** Runs the SessionEnd hook of hooks.json on a copy of the fixture transcript. */
function sessionEnd(dir: string): { code: number | null; stderr: string; transcript: string } {
  const transcripts = tempDir("spl-s025-tr-");
  cpSync(join(FIXTURES, "transcript"), transcripts, { recursive: true });
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, Array<{ hooks: Array<{ command: string; args?: string[] }> }>>;
  };
  const hook = config.hooks.SessionEnd?.[0]?.hooks[0] as { command: string; args?: string[] };
  const pluginRoot = join(ROOT, "plugin");
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, pluginRoot);
  const transcript = join(transcripts, "sess-main.jsonl");
  const r = spawnSync(sub(hook.command), (hook.args ?? []).map(sub), {
    cwd: dir,
    env: {
      PATH: [shimDir, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: dir,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PROJECT_DIR: dir,
    },
    input: JSON.stringify({
      session_id: "sess-fixture",
      transcript_path: transcript,
      cwd: dir,
      hook_event_name: "SessionEnd",
      reason: "other",
    }),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { code: r.status, stderr: r.stderr ?? "", transcript };
}

const tokens = (input: number, output: number, cache_creation = 0, cache_read = 0) => ({
  input,
  output,
  cache_creation,
  cache_read,
  total: input + output + cache_creation + cache_read,
});

const A1 = tokens(150, 15, 5, 1000);
const B2C = tokens(200, 20);
const B2D = tokens(300, 30);
const B2 = tokens(500, 50);
const C3 = tokens(7, 3);
const D4 = tokens(11, 1);
const E5 = tokens(40, 4);

const byId = (agents: Json[]) =>
  [...agents].sort((a, b) => String(a.agent_id).localeCompare(String(b.agent_id)));

describe("S-025 AC4: the session line records each subagent", () => {
  it("one session line, its tokens as before, with one agents entry per subagent", () => {
    const dir = project();
    const r = sessionEnd(dir);
    expect(r.code, r.stderr).toBe(0);
    const lines = ledger(dir);
    expect(lines).toHaveLength(1);
    const line = lines[0] as Json;
    expect(line.session_id).toBe("sess-fixture");
    expect(line.story).toBe("S-501");
    expect(line.tokens).toEqual(
      tokens(1 + 150 + 500 + 7 + 11 + 40, 1 + 15 + 50 + 3 + 1 + 4, 5, 1000),
    );
    expect(byId(line.agents as Json[])).toEqual([
      {
        agent_id: "a1",
        agent_type: "sprintloop:explorer",
        role: "explorer",
        tier: "light",
        effort: "low",
        tokens: A1,
        models: { "model-b": A1 },
      },
      {
        agent_id: "b2",
        agent_type: "sprintloop:reviewer",
        role: "reviewer",
        tier: "strong",
        effort: "high",
        tokens: B2,
        models: { "model-c": B2C, "model-d": B2D },
      },
      {
        agent_id: "c3",
        agent_type: "general-purpose",
        role: null,
        tier: null,
        effort: null,
        tokens: C3,
        models: { "model-a": C3 },
      },
      {
        agent_id: "d4",
        agent_type: null,
        role: null,
        tier: null,
        effort: null,
        tokens: D4,
        models: { "model-b": D4 },
      },
      {
        agent_id: "e5",
        agent_type: "explorer",
        role: "explorer",
        tier: "light",
        effort: "low",
        tokens: E5,
        models: { "model-b": E5 },
      },
    ]);
    const check = spl(dir, "ledger", "check");
    expect(check.status, `${check.stdout}${check.stderr}`).toBe(0);
  });

  it("a role with no entry or an inherit tier is recorded as the workflow maps it", () => {
    const dir = project(
      "roles:\n  reviewer: { tier: inherit, effort: max }\n  refiner: { tier: light, effort: low }\n",
    );
    expect(sessionEnd(dir).code).toBe(0);
    const agents = byId((ledger(dir)[0] as Json).agents as Json[]);
    expect(agents.map((a) => [a.agent_id, a.role, a.tier, a.effort])).toEqual([
      ["a1", "explorer", "inherit", "inherit"],
      ["b2", "reviewer", "inherit", "max"],
      ["c3", null, null, null],
      ["d4", null, null, null],
      ["e5", "explorer", "inherit", "inherit"],
    ]);
  });

  it("an invalid workflow records the roles with no tier or effort, and the line is still written", () => {
    const dir = project("roles:\n  explorer: { tier: model-x }\n");
    expect(sessionEnd(dir).code).toBe(0);
    const agents = byId((ledger(dir)[0] as Json).agents as Json[]);
    expect(agents.map((a) => [a.agent_id, a.role, a.tier, a.effort])).toEqual([
      ["a1", "explorer", null, null],
      ["b2", "reviewer", null, null],
      ["c3", null, null, null],
      ["d4", null, null, null],
      ["e5", "explorer", null, null],
    ]);
  });

  it("a session with no subagents records an empty list", () => {
    const dir = project();
    const transcripts = tempDir("spl-s025-solo-");
    const only = join(transcripts, "solo.jsonl");
    cpSync(join(FIXTURES, "transcript", "sess-main.jsonl"), only);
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
      input: JSON.stringify({ session_id: "solo", transcript_path: only, cwd: dir, reason: "x" }),
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    const line = ledger(dir)[0] as Json;
    expect(line.tokens).toEqual(tokens(1, 1));
    expect(line.agents).toEqual([]);
  });

  it("the published schema describes the agents and rejects a malformed entry", () => {
    const dir = project();
    expect(sessionEnd(dir).code).toBe(0);
    const line = ledger(dir)[0] as Json;
    const agents = line.agents as Json[];
    const broken: Json[] = [
      { ...line, agents: [{ ...agents[0], tokens: { input: 1 } }] },
      { ...line, agents: [{ ...agents[0], role: 7 }] },
      { ...line, agents: [{ ...agents[0], agent_id: "" }] },
      { ...line, agents: { a1: agents[0] } },
      { ...line, agents: [{ ...agents[0], models: { "model-b": { input: -1 } } }] },
    ];
    for (const bad of broken) {
      writeFileSync(join(dir, ".sprint", "ledger.jsonl"), `${JSON.stringify(bad)}\n`);
      const r = spl(dir, "ledger", "check");
      expect(r.status, JSON.stringify(bad.agents)).not.toBe(0);
    }
    const schema = JSON.parse(
      readFileSync(join(ROOT, "src", "ledger", "ledger.schema.json"), "utf8"),
    );
    expect(JSON.stringify(schema)).toContain('"agents"');
  });
});

// ---------------------------------------------------------------------------------------------

const agent = (
  id: string,
  role: string | null,
  tier: string | null,
  effort: string | null,
  models: Record<string, number>,
) => {
  const split = Object.fromEntries(Object.entries(models).map(([m, n]) => [m, tokens(n, 0)]));
  const total = Object.values(models).reduce((a, b) => a + b, 0);
  return {
    agent_id: id,
    agent_type: role ? `sprintloop:${role}` : "general-purpose",
    role,
    tier,
    effort,
    tokens: tokens(total, 0),
    models: split,
  };
};

const session = (id: string, story: string | null, total: number, agents?: Json[]) => ({
  session_id: id,
  story,
  reason: "other",
  ended_at: "2026-02-03T10:00:00.000Z",
  duration_s: 5,
  tokens: tokens(total, 0),
  ...(agents === undefined ? {} : { agents }),
});

const LEDGER = [
  session("sess-1", "S-501", 400, [agent("x1", "explorer", "light", "low", { "model-b": 100 })]),
  session("sess-1", "S-501", 900, [
    agent("x1", "explorer", "light", "low", { "model-b": 150 }),
    agent("x2", "reviewer", "strong", "high", { "model-c": 200, "model-d": 300 }),
  ]),
  session("sess-2", "S-501", 300, [
    agent("y1", "explorer", "light", "low", { "model-b": 50 }),
    agent("y2", null, null, null, { "model-a": 70 }),
  ]),
  {
    kind: "run",
    story: "S-501",
    session_id: "sess-2",
    at: "2026-02-03T10:00:01.000Z",
    duration_ms: 10,
    tokens: tokens(310, 0),
    cost_usd: 0.5,
    models: { "model-a": { ...tokens(310, 0), cost_usd: 0.5 } },
  },
  session("sess-3", "S-502", 60, [
    agent("z1", "implementer", "inherit", "medium", { "model-a": 40 }),
  ]),
  session("sess-4", "S-503", 999, [agent("w1", "explorer", "light", "low", { "model-b": 999 })]),
  session("sess-5", null, 77, [agent("v1", "explorer", "light", "low", { "model-b": 77 })]),
  session("sess-6", "S-502", 20),
];

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

/** The fixture project with `lines` as its ledger, committed in a fresh git repository. */
function withLedger(lines: Json[]): string {
  const dir = project();
  writeFileSync(
    join(dir, ".sprint", "ledger.jsonl"),
    lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
  );
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "fixture"],
  ]) {
    const r = spawnSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  }
  return dir;
}

const ROLE_HEADER = ["Story", "Role", "Tier", "Effort", "Model", "Agents", "Tokens"];

/** The rows of the text table whose header line starts with "Story  Role". */
function textRoles(out: string): string[][] | undefined {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.startsWith("Story  Role"));
  if (start < 0) return undefined;
  expect((lines[start] as string).split(/ {2,}/)).toEqual(ROLE_HEADER);
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length && /^S-\d{3}/.test(lines[i] as string); i++) {
    rows.push((lines[i] as string).trim().split(/ {2,}/));
  }
  return rows;
}

function mdSection(out: string, heading: string): string[] {
  const lines = out.split("\n");
  const start = lines.indexOf(`## ${heading}`);
  expect(start, `## ${heading}`).toBeGreaterThanOrEqual(0);
  const body: string[] = [];
  for (let i = start + 1; i < lines.length && !(lines[i] as string).startsWith("## "); i++) {
    if ((lines[i] as string).trim() !== "") body.push(lines[i] as string);
  }
  return body;
}

const mdCells = (line: string) =>
  line
    .slice(2, -2)
    .split(" | ")
    .map((c) => c.trim());

const sortRows = (rows: string[][]) =>
  [...rows].sort((a, b) => a.join("\t").localeCompare(b.join("\t")));

const EXPECTED_01 = [
  ["S-501", "explorer", "light", "low", "model-b", "2", "200"],
  ["S-501", "none", "none", "none", "model-a", "1", "70"],
  ["S-501", "reviewer", "strong", "high", "model-c", "1", "200"],
  ["S-501", "reviewer", "strong", "high", "model-d", "1", "300"],
  ["S-502", "implementer", "inherit", "medium", "model-a", "1", "40"],
];

describe("S-025 AC5: the report shows tokens per role, tier and model", () => {
  it("text: one row per story, role, tier, effort and model, each agent of a session once", () => {
    const r = spl(withLedger(LEDGER), "report", "sprint-01");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Tokens by role, tier and model");
    expect(sortRows(textRoles(r.stdout) ?? [])).toEqual(sortRows(EXPECTED_01));
  });

  it("markdown: the same rows under their own heading", () => {
    const r = spl(withLedger(LEDGER), "report", "sprint-01", "--format", "md");
    expect(r.status, r.stderr).toBe(0);
    const body = mdSection(r.stdout, "Tokens by role, tier and model");
    expect(mdCells(body[0] as string)).toEqual(ROLE_HEADER);
    expect(sortRows(body.slice(2).map(mdCells))).toEqual(sortRows(EXPECTED_01));
  });

  it("another sprint shows only its own stories' agents", () => {
    const r = spl(withLedger(LEDGER), "report", "sprint-02");
    expect(r.status, r.stderr).toBe(0);
    expect(textRoles(r.stdout)).toEqual([
      ["S-503", "explorer", "light", "low", "model-b", "1", "999"],
    ]);
  });

  it("the story table is the same with or without agents, and keeps 10 columns", () => {
    const stripped = LEDGER.map((l) => {
      const { agents: _agents, ...rest } = l as Json;
      return rest;
    });
    const story = (out: string) => {
      const lines = out.split("\n");
      const start = lines.findIndex((l) => l.startsWith("## Stories"));
      return lines.slice(
        start,
        lines.findIndex((l, i) => i > start + 1 && l.startsWith("## ")),
      );
    };
    const a = spl(withLedger(LEDGER), "report", "sprint-01", "--format", "md");
    const b = spl(withLedger(stripped), "report", "sprint-01", "--format", "md");
    expect(story(a.stdout)).toEqual(story(b.stdout));
    const header = story(a.stdout).find((l) => l.startsWith("| Story"));
    expect(mdCells(header as string)).toHaveLength(10);
  });

  it("with no agents for the sprint's stories, the table says none, in text and markdown", () => {
    const lines = LEDGER.map((l) => {
      const line = l as Json;
      return line.story === "S-503" ? line : (({ agents: _a, ...rest }) => rest)(line);
    });
    for (const sprint of ["sprint-01"]) {
      const text = spl(withLedger(lines), "report", sprint);
      expect(text.status, text.stderr).toBe(0);
      expect(textRoles(text.stdout)).toBeUndefined();
      const title = text.stdout
        .split("\n")
        .find((l) => l.startsWith("Tokens by role, tier and model"));
      expect(title).toMatch(/none/i);
      const md = spl(withLedger(lines), "report", sprint, "--format", "md");
      const body = mdSection(md.stdout, "Tokens by role, tier and model");
      expect(body.filter((l) => l.startsWith("|"))).toEqual([]);
      expect(body.join(" ")).toMatch(/none/i);
    }
  });
});

/** Lists directory entries (used by a self-check that the fixture has five subagents). */
export function fixtureAgents(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (/^agent-.*\.jsonl$/.test(e.name)) out.push(e.name);
    }
  };
  walk(join(FIXTURES, "transcript", "sess-main", "subagents"));
  return out.sort();
}

describe("S-025 fixture self-check", () => {
  it("the fixture transcript has five subagents", () => {
    expect(fixtureAgents()).toEqual([
      "agent-a1.jsonl",
      "agent-b2.jsonl",
      "agent-c3.jsonl",
      "agent-d4.jsonl",
      "agent-e5.jsonl",
    ]);
  });
});
