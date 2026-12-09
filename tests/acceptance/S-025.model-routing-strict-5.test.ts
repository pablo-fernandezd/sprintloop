// Reviewer-written acceptance tests for S-025 (ADR 0008), security review round 3 of #112.
// Locked oracle once committed: do not edit while S-025 is in progress.
//
// AC4 and AC5 end to end, without the CLI: the plugin's SessionEnd hook writes the session line
// from subagent transcripts, then `spl report` reads it back.
// AC5: the role table lists every model with its tokens, whatever the model is named. The locked
// and strict tests check `__proto__` only on the line (AC4), so a ledger reader that drops it
// (review round 2, security N3 and clean N1) passed them all.
// AC4: `models` is the same tokens as `tokens`, split by model, for any number of models.
// Kills: the ledger schema back to a plain record for `models` (report drops `__proto__`); models
// past the cap dropped instead of counted.
// No network: no CLI runs, only `spl` on temporary folders.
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
const HOOK = join(ROOT, "plugin", "hooks", "spl-hook.sh");
const TIMEOUT = 60_000;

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
  shim = temp("spl-s025s5-bin-");
  writeFileSync(join(shim, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`, {
    mode: 0o755,
  });
});

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const GIT = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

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

/** A git copy of the fixture project, the hook run on one explorer subagent, and its ledger. */
function sessionEnd(lines: string[]): { proj: string; code: number | null; out: string } {
  const proj = temp("spl-s025s5-proj-");
  cpSync(PROJECT, proj, { recursive: true });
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
    const r = spawnSync("git", args, { cwd: proj, env, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  }
  const transcripts = temp("spl-s025s5-tr-");
  const main = join(transcripts, "sess.jsonl");
  writeFileSync(
    main,
    `${JSON.stringify({ type: "user", timestamp: "2026-02-03T09:59:00.000Z" })}\n`,
  );
  const sub = join(transcripts, "sess", "subagents");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, "agent-k1.jsonl"), `${lines.join("\n")}\n`);
  writeFileSync(
    join(sub, "agent-k1.meta.json"),
    JSON.stringify({ agentType: "sprintloop:explorer" }),
  );
  const r = spawnSync("sh", [HOOK, "session-end"], {
    cwd: proj,
    env: {
      ...GIT,
      PATH: [shim, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
      HOME: proj,
      CLAUDE_PLUGIN_ROOT: join(ROOT, "plugin"),
      CLAUDE_PROJECT_DIR: proj,
    },
    input: JSON.stringify({
      session_id: "sess-strict-4",
      transcript_path: main,
      cwd: proj,
      hook_event_name: "SessionEnd",
      reason: "other",
    }),
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { proj, code: r.status, out: `${r.stdout}${r.stderr}` };
}

function ledger(proj: string): Json[] {
  return readFileSync(join(proj, ".sprint", "ledger.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Json);
}

function report(dir: string, ...args: string[]) {
  const r = spawnSync("node", [CLI, "report", ...args], {
    cwd: dir,
    env: { ...process.env, ...GIT },
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** Rows of the text table "Tokens by role, tier and model". */
function textRoles(out: string): string[][] {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.startsWith("Story  Role"));
  expect(start, out).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length && /^S-\d{3}/.test(lines[i] as string); i++) {
    rows.push((lines[i] as string).trim().split(/ {2,}/));
  }
  return rows;
}

/** Rows of the Markdown table "Tokens by role, tier and model", with escapes removed. */
function mdRoles(out: string): string[][] {
  const lines = out.split("\n");
  const start = lines.indexOf("## Tokens by role, tier and model");
  expect(start, out).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length && !(lines[i] as string).startsWith("## "); i++) {
    const line = lines[i] as string;
    if (line.startsWith("| S-")) {
      rows.push(
        line
          .slice(2, -2)
          .split(" | ")
          .map((c) => c.trim().replace(/\\(.)/g, "$1")),
      );
    }
  }
  return rows;
}

const sortRows = (rows: string[][]) =>
  [...rows].sort((a, b) => a.join("\t").localeCompare(b.join("\t")));

describe("S-025 strict AC4 and AC5: any model name, any number of models", () => {
  it("spl report lists models named __proto__, constructor and toString with their tokens", () => {
    const r = sessionEnd([
      assistant("m1", "__proto__", 20, 2),
      assistant("m2", "constructor", 10, 1),
      assistant("m3", "toString", 30, 3),
      assistant("m4", "model-b", 40, 4),
    ]);
    expect(r.code, r.out).toBe(0);
    expect(ledger(r.proj)).toHaveLength(1);
    const expected = [
      ["S-501", "explorer", "light", "low", "__proto__", "1", "22"],
      ["S-501", "explorer", "light", "low", "constructor", "1", "11"],
      ["S-501", "explorer", "light", "low", "model-b", "1", "44"],
      ["S-501", "explorer", "light", "low", "toString", "1", "33"],
    ];
    const text = report(r.proj, "sprint-01");
    expect(text.status, text.stderr).toBe(0);
    expect(sortRows(textRoles(text.stdout))).toEqual(sortRows(expected));
    const md = report(r.proj, "sprint-01", "--format", "md");
    expect(md.status, md.stderr).toBe(0);
    expect(sortRows(mdRoles(md.stdout))).toEqual(sortRows(expected));
  });

  it("with many models, an agent's models still split all of its tokens", () => {
    const lines = Array.from({ length: 80 }, (_, i) => assistant(`n${i}`, `model-${i}`, 10, i));
    const r = sessionEnd(lines);
    expect(r.code, r.out).toBe(0);
    const line = ledger(r.proj)[0] as Json;
    const agents = (line.agents ?? []) as Json[];
    expect(agents, "the agents list is on the line").toHaveLength(1);
    const agent = agents[0] as Json;
    const total = 80 * 10 + (79 * 80) / 2;
    expect((agent.tokens as Json).total).toBe(total);
    const models = Object.values(agent.models as Record<string, Json>);
    expect(models.reduce((sum, m) => sum + (m.total as number), 0)).toBe(total);
    const text = report(r.proj, "sprint-01");
    expect(text.status, text.stderr).toBe(0);
    const tokens = textRoles(text.stdout).reduce((sum, row) => sum + Number(row[6]), 0);
    expect(tokens).toBe(total);
  });
});
