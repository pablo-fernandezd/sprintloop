// Reviewer-written acceptance tests for S-025 (ADR 0008), clean-context review round 4 of #112.
// Locked oracle once committed: do not edit while S-025 is in progress.
//
// They assert only what S-025's criteria already require, on copies of the locked fixture
// project in temporary folders. No network: no CLI runs, only the plugin's hook and `spl`.
//
// Mutants that pass every locked and strict test before this file, and that it kills:
//   W1  a SPRINTLOOP_MODEL_<TIER> value of only whitespace is trimmed to nothing and inherits
//       (AC2: a value that is not a plain model identifier makes the hook deny the call; only a
//       unit test held it).
//   R1  the text report spreads the rows of "Tokens by role, tier and model" into one call, and
//   R2  the Markdown report does the same: `spl report` then crashes on four session lines of
//       1000 agents with 50 models each, which the hook's caps allow (AC5: the table lists every
//       role, tier, effort and model; only stories and problems had a large-report unit test).
//   F1  subagent files are opened without O_NONBLOCK: a meta file that is a FIFO blocks the
//       SessionEnd hook until it is killed, so the session line is lost (AC4: the one session
//       line gets one entry per subagent, `agent_type` null when the meta file says nothing).
import { spawnSync } from "node:child_process";
import {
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
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-025", "project");
const HOOKS_JSON = join(ROOT, "plugin", "hooks", "hooks.json");
/** The plugin root placeholder of hooks.json, spelled so that it is not a template string. */
const PLACEHOLDER = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
const TIMEOUT = 60_000;
const GIT = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

type Json = Record<string, unknown>;
const dirs: string[] = [];
let shim = "";

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

beforeAll(() => {
  expect(existsSync(CLI), "build first: dist/cli.js is missing").toBe(true);
  shim = temp("spl-s025s6-bin-");
  writeFileSync(join(shim, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`, {
    mode: 0o755,
  });
});

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A copy of the locked fixture project, committed to a new git repository. */
function project(): string {
  const dir = temp("spl-s025s6-proj-");
  cpSync(PROJECT, dir, { recursive: true });
  const env = {
    ...GIT,
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "f"],
  ]) {
    const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  }
  return dir;
}

/** The plugin's PreToolUse hook, as hooks.json runs it, on one Agent call. */
function preToolUse(dir: string, subagentType: string, vars: Record<string, string>) {
  const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
    hooks: Record<string, Array<{ hooks: Array<{ command: string; args?: string[] }> }>>;
  };
  const hooks = (config.hooks.PreToolUse ?? []).flatMap((e) => e.hooks);
  expect(hooks).toHaveLength(1);
  const hook = hooks[0] as { command: string; args?: string[] };
  const sub = (s: string) => s.replaceAll(PLACEHOLDER, join(ROOT, "plugin"));
  const [file, args] =
    hook.args !== undefined
      ? [sub(hook.command), hook.args.map(sub)]
      : ["bash", ["-c", sub(hook.command)]];
  const toolInput = { description: "find it", prompt: "Where is it?", subagent_type: subagentType };
  const r = spawnSync(file, args, {
    cwd: dir,
    env: {
      ...GIT,
      PATH: [shim, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
      HOME: dir,
      CLAUDE_PLUGIN_ROOT: join(ROOT, "plugin"),
      CLAUDE_PROJECT_DIR: dir,
      ...vars,
    },
    input: JSON.stringify({
      session_id: "strict-6",
      transcript_path: join(dir, "transcript.jsonl"),
      cwd: dir,
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input: toolInput,
      tool_use_id: "toolu_strict_6",
    }),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  const out = (r.stdout ?? "").trim();
  const answer = out === "" ? undefined : (JSON.parse(out) as { hookSpecificOutput?: Json });
  return { code: r.status, stderr: r.stderr ?? "", answer: answer?.hookSpecificOutput, toolInput };
}

describe("S-025 strict AC2: a tier variable of only whitespace is not a model identifier", () => {
  it("control: the same calls are rewritten when the variables name a model", () => {
    const dir = project();
    const r = preToolUse(dir, "sprintloop:explorer", { SPRINTLOOP_MODEL_LIGHT: "model-b" });
    expect(r.code, r.stderr).toBe(0);
    expect(r.answer?.updatedInput).toEqual({ ...r.toolInput, model: "model-b", effort: "low" });
    const s = preToolUse(dir, "reviewer", { SPRINTLOOP_MODEL_STRONG: "model-c" });
    expect(s.code, s.stderr).toBe(0);
    expect(s.answer?.updatedInput).toEqual({ ...s.toolInput, model: "model-c", effort: "high" });
  });

  for (const value of [" ", "\t", "   "]) {
    it(`a variable holding ${JSON.stringify(value)} denies the call and names it`, () => {
      const dir = project();
      for (const [type, name] of [
        ["sprintloop:explorer", "SPRINTLOOP_MODEL_LIGHT"],
        ["reviewer", "SPRINTLOOP_MODEL_STRONG"],
      ] as const) {
        const r = preToolUse(dir, type, { [name]: value });
        expect(r.code, r.stderr).toBe(2);
        expect(r.answer?.permissionDecision).toBe("deny");
        expect(String(r.answer?.permissionDecisionReason)).toContain(name);
        expect(r.answer?.updatedInput).toBeUndefined();
      }
    });
  }
});

describe("S-025 strict AC4: a meta file that is not a regular file does not stop the line", () => {
  it("a FIFO meta file: the SessionEnd hook appends the line, that agent's type null", () => {
    const dir = project();
    const transcripts = temp("spl-s025s6-tr-");
    const main = join(transcripts, "sess.jsonl");
    writeFileSync(main, `${JSON.stringify({ type: "user", timestamp: "2026-02-03T09:59:00Z" })}\n`);
    const sub = join(transcripts, "sess", "subagents");
    mkdirSync(sub, { recursive: true });
    const usage = { input_tokens: 5, output_tokens: 2 };
    for (const id of ["f1", "k1"]) {
      const message = { id: `m-${id}`, model: "model-b", role: "assistant", usage };
      const entry = { type: "assistant", timestamp: "2026-02-03T10:00:00Z", uuid: id, message };
      writeFileSync(join(sub, `agent-${id}.jsonl`), `${JSON.stringify(entry)}\n`);
    }
    writeFileSync(join(sub, "agent-k1.meta.json"), JSON.stringify({ agentType: "reviewer" }));
    const fifo = spawnSync("mkfifo", [join(sub, "agent-f1.meta.json")], { encoding: "utf8" });
    expect(fifo.status, fifo.stderr).toBe(0);
    const config = JSON.parse(readFileSync(HOOKS_JSON, "utf8")) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string; args?: string[] }> }>>;
    };
    const hook = (config.hooks.SessionEnd ?? []).flatMap((e) => e.hooks)[0] as {
      command: string;
      args?: string[];
    };
    const plugin = (s: string) => s.replaceAll(PLACEHOLDER, join(ROOT, "plugin"));
    const [file, args] =
      hook.args !== undefined
        ? [plugin(hook.command), hook.args.map(plugin)]
        : ["bash", ["-c", plugin(hook.command)]];
    const r = spawnSync(file, args, {
      cwd: dir,
      env: {
        ...GIT,
        PATH: [shim, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
        HOME: dir,
        CLAUDE_PLUGIN_ROOT: join(ROOT, "plugin"),
        CLAUDE_PROJECT_DIR: dir,
      },
      input: JSON.stringify({
        session_id: "strict-6-fifo",
        transcript_path: main,
        cwd: dir,
        hook_event_name: "SessionEnd",
        reason: "other",
      }),
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(r.status, `${r.error ?? ""}${r.stdout}${r.stderr}`).toBe(0);
    const lines = readFileSync(join(dir, ".sprint", "ledger.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as Json);
    expect(lines).toHaveLength(1);
    const agents = ((lines[0] as Json).agents ?? []) as Json[];
    const byId = Object.fromEntries(agents.map((a) => [a.agent_id, a]));
    expect(Object.keys(byId).sort()).toEqual(["f1", "k1"]);
    expect((byId.f1 as Json).agent_type).toBeNull();
    expect(((byId.f1 as Json).tokens as Json).total).toBe(7);
    expect((byId.k1 as Json).agent_type).toBe("reviewer");
  });
});

describe("S-025 strict AC5: the role table lists every row of a large ledger", () => {
  const SESSIONS = 4;
  const AGENTS = 1000;
  const MODELS = 50;
  const tokens = (n: number) =>
    `{"input":${n},"output":0,"cache_creation":0,"cache_read":0,"total":${n}}`;

  /** Session lines as the SessionEnd hook writes them, within its caps (1000 agents, 50 models). */
  function ledger(): string {
    const lines: string[] = [];
    for (let s = 0; s < SESSIONS; s++) {
      const agents: string[] = [];
      for (let a = 0; a < AGENTS; a++) {
        const models: string[] = [];
        for (let m = 0; m < MODELS; m++) models.push(`"m${s}.${a}.${m}":${tokens(1)}`);
        agents.push(
          `{"agent_id":"a${s}-${a}","agent_type":"sprintloop:explorer","role":"explorer",` +
            `"tier":"light","effort":"low","tokens":${tokens(MODELS)},"models":{${models.join(",")}}}`,
        );
      }
      lines.push(
        `{"kind":"session","session_id":"strict-6-${s}","story":"S-501","reason":"other",` +
          `"ended_at":"2026-02-03T10:0${s}:00.000Z","duration_s":60,` +
          `"tokens":${tokens(AGENTS * MODELS)},"agents":[${agents.join(",")}]}`,
      );
    }
    return `${lines.join("\n")}\n`;
  }

  function report(dir: string, ...args: string[]) {
    const r = spawnSync("node", [CLI, "report", "sprint-01", ...args], {
      cwd: dir,
      env: { ...process.env, ...GIT },
      encoding: "utf8",
      timeout: TIMEOUT,
      maxBuffer: 512 * 1024 * 1024,
    });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  }

  it("200,000 role rows from four hook-sized session lines, in text and Markdown", () => {
    const dir = project();
    writeFileSync(join(dir, ".sprint", "ledger.jsonl"), ledger());
    const rows = SESSIONS * AGENTS * MODELS;

    const text = report(dir);
    expect(text.status, text.stderr.slice(0, 2000)).toBe(0);
    const textRows = text.stdout
      .split("\n")
      .filter((l) => /^S-501 +explorer +light +low +m\d/.test(l))
      .map((l) => l.trim().split(/ +/));
    expect(textRows).toHaveLength(rows);
    expect(textRows).toContainEqual(["S-501", "explorer", "light", "low", "m3.999.49", "1", "1"]);
    expect(textRows.reduce((sum, r) => sum + Number(r[6]), 0)).toBe(rows);

    const md = report(dir, "--format", "md");
    expect(md.status, md.stderr.slice(0, 2000)).toBe(0);
    const mdRows = md.stdout
      .split("\n")
      .filter((l) => l.startsWith("| S-501 | explorer | light | low | m"))
      .map((l) => l.slice(2, -2).split(" | "));
    expect(mdRows).toHaveLength(rows);
    expect(mdRows).toContainEqual(["S-501", "explorer", "light", "low", "m0.0.0", "1", "1"]);
  }, 120_000);
});
