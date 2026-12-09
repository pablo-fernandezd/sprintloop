// Reviewer-written acceptance tests for S-025 (ADR 0008), clean review round 3 of #112.
// Locked oracle once committed: do not edit while S-025 is in progress.
//
// AC4 and AC5 together: the SessionEnd hook splits a subagent's tokens by the model each message
// names (AC4), and `spl report <sprint>` lists every role, tier, effort and model of the sprint's
// stories with the number of agents and their tokens (AC5). The locked and strict tests check
// built-in property names (`constructor`, `__proto__`, `toString`) on the session line only, and
// the report with `model-*` names only. Here one subagent's messages name six models, some named
// like built-in properties, and the report made from the line the hook wrote must list all six,
// each with its own tokens, in text and in Markdown.
// Kills: the ledger reader dropping a model named `__proto__` (zod's record, or a plain object),
// so that its tokens leave the report; and an agent's models capped below six.
// No network: the hook and `spl` run locally on temporary copies of the locked fixture project.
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-025", "project");
const HOOK = join(ROOT, "plugin", "hooks", "spl-hook.sh");
const TIMEOUT = 60_000;
const GIT = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const ROLE_HEADER = ["Story", "Role", "Tier", "Effort", "Model", "Agents", "Tokens"];
const TITLE = "Tokens by role, tier and model";

const dirs: string[] = [];
let shim = "";

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

beforeAll(() => {
  expect(existsSync(CLI), "build first: dist/cli.js is missing").toBe(true);
  shim = temp("spl-s025s4-bin-");
  writeFileSync(join(shim, "spl"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`);
  chmodSync(join(shim, "spl"), 0o755);
});

afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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

/** Six models, each named by one message, with its tokens (input + output). */
const MODELS: Array<[string, number, number]> = [
  ["__proto__", 20, 2],
  ["constructor", 10, 1],
  ["toString", 30, 3],
  ["valueOf", 40, 4],
  ["model-b", 50, 5],
  ["model-c", 60, 6],
];

function run(cmd: string, args: string[], cwd: string, input?: string) {
  const r = spawnSync(cmd, args, {
    cwd,
    env: {
      PATH: [shim, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
      HOME: cwd,
      CLAUDE_PLUGIN_ROOT: join(ROOT, "plugin"),
      CLAUDE_PROJECT_DIR: cwd,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      ...GIT,
    },
    input,
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "" };
}

/** The project after one session whose explorer used MODELS, ledger committed in git. */
function projectAfterSession(): string {
  const proj = temp("spl-s025s4-proj-");
  cpSync(PROJECT, proj, { recursive: true });
  const transcripts = temp("spl-s025s4-tr-");
  const main = join(transcripts, "sess.jsonl");
  writeFileSync(main, `${JSON.stringify({ type: "user", timestamp: "2026-02-03T09:59:00Z" })}\n`);
  const sub = join(transcripts, "sess", "subagents");
  mkdirSync(sub, { recursive: true });
  const lines = MODELS.map(([model, i, o], n) => assistant(`m${n}`, model, i, o));
  writeFileSync(join(sub, "agent-k1.jsonl"), `${lines.join("\n")}\n`);
  writeFileSync(
    join(sub, "agent-k1.meta.json"),
    JSON.stringify({ agentType: "sprintloop:explorer" }),
  );
  const input = JSON.stringify({
    session_id: "sess-strict-4",
    transcript_path: main,
    cwd: proj,
    hook_event_name: "SessionEnd",
    reason: "other",
  });
  const hook = run("sh", [HOOK, "session-end"], proj, input);
  expect(hook.status, hook.out).toBe(0);
  const ledger = readFileSync(join(proj, ".sprint", "ledger.jsonl"), "utf8")
    .trim()
    .split("\n");
  expect(ledger).toHaveLength(1);
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "x"],
  ]) {
    const r = run("git", args, proj);
    expect(r.status, r.out).toBe(0);
  }
  return proj;
}

const EXPECTED = MODELS.map(([model, i, o]) => [
  "S-501",
  "explorer",
  "light",
  "low",
  model,
  "1",
  String(i + o),
]);
const sortRows = (rows: string[][]) =>
  [...rows].sort((a, b) => a.join("\t").localeCompare(b.join("\t")));

describe("S-025 strict AC4, AC5: every model of an agent reaches the report with its tokens", () => {
  it("six models, some named like built-in properties: six rows, in text and markdown", () => {
    const proj = projectAfterSession();

    const text = run("node", [CLI, "report", "sprint-01"], proj);
    expect(text.status, text.out).toBe(0);
    const lines = text.stdout.split("\n");
    const start = lines.findIndex((l) => l.startsWith("Story  Role"));
    expect(start, text.stdout).toBeGreaterThan(-1);
    expect((lines[start - 1] ?? "").startsWith(TITLE)).toBe(true);
    expect((lines[start] as string).split(/ {2,}/)).toEqual(ROLE_HEADER);
    const rows: string[][] = [];
    for (let i = start + 1; i < lines.length && /^S-\d{3}/.test(lines[i] as string); i++) {
      rows.push((lines[i] as string).trim().split(/ {2,}/));
    }
    expect(sortRows(rows)).toEqual(sortRows(EXPECTED));

    const md = run("node", [CLI, "report", "sprint-01", "--format", "md"], proj);
    expect(md.status, md.out).toBe(0);
    const mdLines = md.stdout.split("\n");
    const at = mdLines.indexOf(`## ${TITLE}`);
    expect(at, md.stdout).toBeGreaterThan(-1);
    const body: string[] = [];
    for (let i = at + 1; i < mdLines.length && !(mdLines[i] as string).startsWith("## "); i++) {
      if ((mdLines[i] as string).startsWith("|")) body.push(mdLines[i] as string);
    }
    const cells = (l: string) =>
      l
        .slice(2, -2)
        .split(" | ")
        .map((c) => c.trim().replace(/\\(.)/g, "$1"));
    expect(cells(body[0] as string)).toEqual(ROLE_HEADER);
    expect(sortRows(body.slice(2).map(cells))).toEqual(sortRows(EXPECTED));
  });
});
