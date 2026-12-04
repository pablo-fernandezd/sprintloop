// Reviewer-written acceptance tests for S-025 (ADR 0008), from the clean-context review of PR #112.
// They assert only what S-025's criteria already require, and reuse the locked fixtures in
// tests/fixtures/locked/S-025 (copied to temporary folders; nothing is written to the repository).
//
// Mutants that survive the locked tests (tests/acceptance/S-025.model-routing.test.ts) and that
// these tests kill:
//   A4  the hook reads a tier's model from a committed `.sprint/workflow.yaml` map (`models:`)
//       when SPRINTLOOP_MODEL_<TIER> is unset (AC1 "a tier that has no variable leaves the field";
//       AC2 "no committed file names a model").
//   A5  the hook reads SPRINTLOOP_MODEL_<TIER> from a committed `.env` file in the project.
//   B4  the identifier check is a blacklist (no space, `;`, `/`, leading `-`), so `model:b`,
//       `model$b`, `_model` and the like pass (AC2 grammar).
//   B5  the identifier may start with `_` (`\w`), not only a letter or digit (AC2).
//   B6  the identifier also allows `:` (AC2).
//   C6  SessionEnd leaves `agents` off the session line when no story is in progress (AC4: the
//       one session line gets an `agents` list, whatever its story).
//   C9  the published JSON Schema refuses `agent_type: null`, which the hook writes (AC4: the
//       line matches the published ledger schema).
//   C10 the published JSON Schema does not require the agent fields (AC4).
//   D4  the report drops an agent that has a role but no tier or effort (invalid workflow)
//       (AC5: an agent with no role, tier or effort is listed as `none`).
//   D5  the report shows the missing tier or effort of a known role as `inherit`, not `none` (AC5).
//   D6  the report counts the last session line that has agents, not the last session line
//       (AC5: only the last session line of a session counts).
//   D7  the report keeps one last line per session and story, not per session (AC5).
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
import Ajv2020 from "ajv/dist/2020.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-025");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
const SCHEMA_FILE = join(ROOT, "src", "ledger", "ledger.schema.json");
const NODE_DIR = dirname(process.execPath);
const PLACEHOLDER = "${CLAUDE_PLUGIN_ROOT}";
const TIMEOUT = 120_000;

type Json = Record<string, unknown>;

const dirs: string[] = [];
let shimDir = "";

beforeAll(() => {
  expect(existsSync(CLI), "build first: dist/cli.js is missing").toBe(true);
  shimDir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s025s-bin-")));
  writeFileSync(join(shimDir, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
  chmodSync(join(shimDir, "spl"), 0o755);
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

afterAll(() => {
  if (shimDir !== "") rmSync(shimDir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** A copy of the locked fixture project, with `roles` replaced when `roles` is given. */
function project(roles?: string): string {
  const dir = tempDir("spl-s025s-proj-");
  cpSync(join(FIXTURES, "project"), dir, { recursive: true });
  if (roles !== undefined) {
    const file = join(dir, ".sprint", "workflow.yaml");
    const text = readFileSync(file, "utf8");
    writeFileSync(file, `${text.slice(0, text.indexOf("roles:"))}${roles}`);
  }
  return dir;
}

/** The hook command `event` of hooks.json, as Claude Code runs it. */
function hookCommand(event: string): [string, string[]] {
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<
      string,
      Array<{ hooks: Array<{ type: string; command: string; args?: string[] }> }>
    >;
  };
  const hooks = (config.hooks[event] ?? [])
    .flatMap((e) => e.hooks)
    .filter((h) => h.type === "command");
  expect(hooks.length, `${event} command hooks`).toBe(1);
  const hook = hooks[0] as { command: string; args?: string[] };
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, join(ROOT, "plugin"));
  return hook.args !== undefined
    ? [sub(hook.command), hook.args.map(sub)]
    : ["bash", ["-c", sub(hook.command)]];
}

function runHook(event: string, dir: string, input: Json, vars: Record<string, string> = {}) {
  const [file, args] = hookCommand(event);
  const r = spawnSync(file, args, {
    cwd: dir,
    env: {
      PATH: [shimDir, NODE_DIR, "/usr/bin", "/bin"].join(delimiter),
      HOME: dir,
      CLAUDE_PLUGIN_ROOT: join(ROOT, "plugin"),
      CLAUDE_PROJECT_DIR: dir,
      ...vars,
    },
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { code: r.status, out: (r.stdout ?? "").trim(), stderr: r.stderr ?? "" };
}

const call = (type: string): Json => ({
  description: "find the thing",
  prompt: "Where is the thing defined?",
  subagent_type: type,
});

function preToolUse(dir: string, toolInput: Json, vars: Record<string, string> = {}) {
  const r = runHook(
    "PreToolUse",
    dir,
    {
      session_id: "fixture-session",
      transcript_path: join(dir, "transcript.jsonl"),
      cwd: dir,
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input: toolInput,
      tool_use_id: "toolu_fixture",
    },
    vars,
  );
  const json = r.out === "" ? undefined : (JSON.parse(r.out) as { hookSpecificOutput?: Json });
  return { ...r, answer: json?.hookSpecificOutput };
}

function expectRewrite(r: ReturnType<typeof preToolUse>, expected: Json) {
  expect(r.code, r.stderr).toBe(0);
  expect(r.answer?.permissionDecision).toBeUndefined();
  expect(r.answer?.updatedInput).toEqual(expected);
}

function expectDenied(r: ReturnType<typeof preToolUse>, mention: RegExp) {
  expect(r.code).toBe(2);
  expect(r.answer?.permissionDecision).toBe("deny");
  expect(String(r.answer?.permissionDecisionReason)).toMatch(mention);
  expect(r.answer?.updatedInput).toBeUndefined();
}

// ---------------------------------------------------------------------------------------------

describe("S-025 strict AC1, AC2: a tier's model comes from the environment only", () => {
  it("a committed map in workflow.yaml or a project .env file never names the model", () => {
    const dir = project();
    const workflow = join(dir, ".sprint", "workflow.yaml");
    writeFileSync(
      workflow,
      `${readFileSync(workflow, "utf8")}models:\n  light: model-q\ntiers:\n  light: model-q\n`,
    );
    for (const file of [join(dir, ".env"), join(dir, ".sprint", ".env")]) {
      writeFileSync(file, "SPRINTLOOP_MODEL_LIGHT=model-q\nSPRINTLOOP_MODEL_STRONG=model-q\n");
    }
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(
      join(dir, ".claude", "settings.local.json"),
      '{"env":{"SPRINTLOOP_MODEL_LIGHT":"model-q"}}',
    );
    const explorer = call("sprintloop:explorer");
    expectRewrite(preToolUse(dir, explorer), { ...explorer, effort: "low" });
    const reviewer = call("reviewer");
    expectRewrite(preToolUse(dir, reviewer), { ...reviewer, effort: "high" });
    expectRewrite(preToolUse(dir, explorer, { SPRINTLOOP_MODEL_LIGHT: "model-b" }), {
      ...explorer,
      model: "model-b",
      effort: "low",
    });
  });
});

describe("S-025 strict AC2: only a plain model identifier passes", () => {
  const bad = [
    "_model",
    ".model",
    "[model]",
    "model:b",
    "model$b",
    "model'b",
    'model"b',
    "model@b",
    "model*b",
    "model,b",
    "model\\b",
    "model(b)",
    "model\tb",
    "modèl-b",
  ];
  for (const value of bad) {
    it(`a variable holding ${JSON.stringify(value)} denies the call and names it`, () => {
      const dir = project();
      expectDenied(
        preToolUse(dir, call("sprintloop:explorer"), { SPRINTLOOP_MODEL_LIGHT: value }),
        /SPRINTLOOP_MODEL_LIGHT/,
      );
      expectDenied(
        preToolUse(dir, call("reviewer"), { SPRINTLOOP_MODEL_STRONG: value }),
        /SPRINTLOOP_MODEL_STRONG/,
      );
    });
  }

  it("letters, digits, '.', '_', '-', '[' and ']' after a letter or digit pass", () => {
    const dir = project();
    for (const value of ["M", "9", "9a", "a.b_c-d[e]", "Model-B.2_x[y]"]) {
      expectRewrite(
        preToolUse(dir, call("sprintloop:explorer"), { SPRINTLOOP_MODEL_LIGHT: value }),
        {
          ...call("sprintloop:explorer"),
          model: value,
          effort: "low",
        },
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------

function ledger(dir: string): Json[] {
  const file = join(dir, ".sprint", "ledger.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Json);
}

function sessionEnd(dir: string) {
  const transcripts = tempDir("spl-s025s-tr-");
  cpSync(join(FIXTURES, "transcript"), transcripts, { recursive: true });
  return runHook("SessionEnd", dir, {
    session_id: "sess-strict",
    transcript_path: join(transcripts, "sess-main.jsonl"),
    cwd: dir,
    hook_event_name: "SessionEnd",
    reason: "other",
  });
}

function publishedSchema(): (value: unknown) => boolean {
  // ajv/dist/2020.js is CommonJS: its class is the default export or its `default` property.
  const mod = Ajv2020 as unknown as { default?: typeof Ajv2020 };
  const Ajv = mod.default ?? Ajv2020;
  const validate = new Ajv({ allErrors: true, allowUnionTypes: true, logger: false }).compile(
    JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as Json,
  );
  return (value) => validate(value) === true;
}

describe("S-025 strict AC4: the session line and the published schema", () => {
  it("the agents list is recorded when no story is in progress (story null)", () => {
    const dir = project();
    const story = join(dir, ".sprint", "stories", "S-501.md");
    writeFileSync(
      story,
      readFileSync(story, "utf8").replace(/^status: in_progress$/m, "status: merged"),
    );
    const r = sessionEnd(dir);
    expect(r.code, r.stderr).toBe(0);
    const lines = ledger(dir);
    expect(lines).toHaveLength(1);
    const line = lines[0] as Json;
    expect(line.story).toBeNull();
    const agents = (line.agents as Json[]) ?? [];
    expect(agents.map((a) => [a.agent_id, a.role, a.tier, a.effort]).sort()).toEqual([
      ["a1", "explorer", "light", "low"],
      ["b2", "reviewer", "strong", "high"],
      ["c3", null, null, null],
      ["d4", null, null, null],
      ["e5", "explorer", "light", "low"],
    ]);
  });

  it("the line the hook writes matches the published JSON Schema, which refuses broken agents", () => {
    const dir = project();
    expect(sessionEnd(dir).code).toBe(0);
    const line = ledger(dir)[0] as Json;
    const agents = line.agents as Json[];
    expect(agents.some((a) => a.agent_type === null && a.role === null)).toBe(true);
    const valid = publishedSchema();
    expect(valid(line), JSON.stringify(line)).toBe(true);
    const invalidRoles = project("roles:\n  explorer: { tier: model-x }\n");
    expect(sessionEnd(invalidRoles).code).toBe(0);
    expect(valid(ledger(invalidRoles)[0])).toBe(true);
    const first = agents[0] as Json;
    const without = (key: string) => {
      const { [key]: _gone, ...rest } = first;
      return rest;
    };
    const broken: unknown[] = [
      ...["agent_id", "agent_type", "role", "tier", "effort", "tokens", "models"].map(without),
      { ...first, agent_type: 7 },
      { ...first, tier: "" },
      { ...first, tokens: { input: 1 } },
      { ...first, models: { "model-b": { input: 1 } } },
      { ...first, models: [] },
    ];
    for (const agent of broken) {
      expect(valid({ ...line, agents: [agent] }), JSON.stringify(agent)).toBe(false);
    }
    expect(valid({ ...line, agents: first })).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------

const tokens = (n: number) => ({ input: n, output: 0, cache_creation: 0, cache_read: 0, total: n });

const agent = (
  id: string,
  role: string | null,
  tier: string | null,
  effort: string | null,
  models: Record<string, number>,
) => {
  const total = Object.values(models).reduce((a, b) => a + b, 0);
  return {
    agent_id: id,
    agent_type: role ? `sprintloop:${role}` : "general-purpose",
    role,
    tier,
    effort,
    tokens: tokens(total),
    models: Object.fromEntries(Object.entries(models).map(([m, n]) => [m, tokens(n)])),
  };
};

const session = (id: string, story: string | null, total: number, agents?: Json[]) => ({
  session_id: id,
  story,
  reason: "other",
  ended_at: "2026-02-03T10:00:00.000Z",
  duration_s: 5,
  tokens: tokens(total),
  ...(agents === undefined ? {} : { agents }),
});

/** The fixture project with `lines` as its ledger, committed in a fresh git repository. */
function withLedger(lines: Json[]): string {
  const dir = project();
  writeFileSync(
    join(dir, ".sprint", "ledger.jsonl"),
    lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
  );
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "fixture"],
  ]) {
    const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  }
  return dir;
}

function report(dir: string, ...args: string[]) {
  const r = spawnSync("node", [CLI, "report", ...args], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const ROLE_HEADER = ["Story", "Role", "Tier", "Effort", "Model", "Agents", "Tokens"];

/** The rows of the text table "Tokens by role, tier and model", or undefined. */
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

function mdRoles(out: string): string[][] {
  const lines = out.split("\n");
  const start = lines.indexOf("## Tokens by role, tier and model");
  expect(start).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length && !(lines[i] as string).startsWith("## "); i++) {
    const line = lines[i] as string;
    if (line.startsWith("| S-"))
      rows.push(
        line
          .slice(2, -2)
          .split(" | ")
          .map((c) => c.trim()),
      );
  }
  return rows;
}

const sortRows = (rows: string[][]) =>
  [...rows].sort((a, b) => a.join("\t").localeCompare(b.join("\t")));

describe("S-025 strict AC5: the role table", () => {
  const LEDGER = [
    // A known role whose tier and effort are null (the workflow did not validate).
    session("sess-1", "S-501", 500, [
      agent("k1", "explorer", null, null, { "model-b": 30 }),
      agent("k2", "reviewer", "strong", "high", { "model-c": 40 }),
    ]),
    // The last session line of sess-2 has no agents: the earlier agents do not count.
    session("sess-2", "S-501", 100, [agent("g1", "implementer", "light", "low", { "model-e": 9 })]),
    session("sess-2", "S-501", 200),
    // The last session line of sess-3 names S-502: only its agents count, under S-502.
    session("sess-3", "S-501", 50, [agent("m1", "refiner", "standard", "max", { "model-f": 5 })]),
    session("sess-3", "S-502", 80, [agent("m2", "refiner", "standard", "max", { "model-f": 8 })]),
  ];
  const EXPECTED = [
    ["S-501", "explorer", "none", "none", "model-b", "1", "30"],
    ["S-501", "reviewer", "strong", "high", "model-c", "1", "40"],
    ["S-502", "refiner", "standard", "max", "model-f", "1", "8"],
  ];

  it("text and markdown: none for a missing tier or effort, and each session's last line only", () => {
    const dir = withLedger(LEDGER);
    const text = report(dir, "sprint-01");
    expect(text.status, text.stderr).toBe(0);
    expect(sortRows(textRoles(text.stdout) ?? [])).toEqual(sortRows(EXPECTED));
    const md = report(dir, "sprint-01", "--format", "md");
    expect(md.status, md.stderr).toBe(0);
    expect(sortRows(mdRoles(md.stdout))).toEqual(sortRows(EXPECTED));
  });
});
