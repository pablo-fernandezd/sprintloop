// Reviewer-written acceptance tests for S-018 (ADR 0008, review round 1 of #79).
// Locked oracle: do not edit. They assert only what AC2 to AC7 and the refine rules of the story
// already require, on cases the first oracle left open.
//
// Each test copies the locked fixture project (tests/fixtures/locked/S-018/project, read only) to
// a temp dir, commits it with an isolated git config, changes the copy, and runs the built CLI.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const CLI = join(ROOT, "dist", "cli.js");
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-018", "project");
const TIMEOUT = 60_000;

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const BASE_UNATTRIBUTED = "2, tokens: 70 (+1 without tokens)";

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A copy of the fixture project, committed once. */
function project(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s018-strict-")));
  temps.push(dir);
  cpSync(PROJECT, dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "initial");
  return dir;
}

function spl(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    env: GIT_ENV,
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const storyFile = (dir: string, id: string) => join(dir, ".sprint", "stories", `${id}.md`);

function edit(dir: string, id: string, change: (text: string) => string, message: string): void {
  const file = storyFile(dir, id);
  writeFileSync(file, change(readFileSync(file, "utf8")));
  git(dir, "commit", "-q", "-am", message);
}

const setStatus = (status: string) => (text: string) =>
  text.replace(/^status: .*$/m, `status: ${status}`);

function appendLedger(dir: string, lines: object[]): void {
  appendFileSync(
    join(dir, ".sprint", "ledger.jsonl"),
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
  );
}

const tokens = (total: number) => ({
  input: total,
  output: 0,
  cache_creation: 0,
  cache_read: 0,
  total,
});

const session = (id: string, story: string | null, total: number) => ({
  session_id: id,
  story,
  reason: "other",
  ended_at: "2026-01-09T10:00:00.000Z",
  duration_s: 1,
  tokens: tokens(total),
});

const run = (id: string, story: string, total: number, cost: number, models?: object) => ({
  kind: "run",
  story,
  session_id: id,
  at: "2026-01-09T10:00:00.000Z",
  duration_ms: 1,
  tokens: tokens(total),
  cost_usd: cost,
  ...(models ? { models } : {}),
});

const gate = (name: string, story: string, ok: boolean) => ({
  kind: "gate",
  gate: name,
  story,
  at: "2026-01-09T10:00:00.000Z",
  command: "spl check dod",
  ok,
  manual: false,
});

type Row = Record<string, string>;

/** The text table whose header starts with `first`; columns are split on two or more spaces. */
function textTable(out: string, first: string): Row[] {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`${first}  `));
  expect(start, `text table starting with ${first}`).toBeGreaterThanOrEqual(0);
  const header = (lines[start] as string).trim().split(/ {2,}/);
  const rows: Row[] = [];
  for (let i = start + 1; i < lines.length && /^S-\d{3}/.test(lines[i] as string); i++) {
    const parts = (lines[i] as string).split(/ {2,}/);
    const cells = [
      ...parts.slice(0, header.length - 1),
      parts
        .slice(header.length - 1)
        .join("  ")
        .trimEnd(),
    ];
    rows.push(Object.fromEntries(header.map((h, j) => [h, cells[j] ?? ""])));
  }
  return rows;
}

const pick = (rows: Row[], ...columns: string[]) =>
  rows.map((r) => [r.Story ?? "", ...columns.map((c) => r[c] ?? "")]);

/** Splits a Markdown table row on unescaped pipes, then removes backslash escapes. */
function mdCells(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && i + 1 < line.length) {
      cell += line[i + 1];
      i++;
    } else if (c === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += c;
  }
  cells.push(cell.trim());
  return cells.slice(1, -1);
}

/** The rows of the table under `## <heading>`, header first; each line of it starts with `|`. */
function mdTable(out: string, heading: string): string[][] {
  const lines = out.split("\n");
  const start = lines.indexOf(`## ${heading}`);
  expect(start, `heading ## ${heading}`).toBeGreaterThanOrEqual(0);
  const table: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i] as string;
    if (l.startsWith("## ")) break;
    if (l.startsWith("|")) table.push(l);
    else if (table.length > 0) break;
  }
  expect(table.length).toBeGreaterThanOrEqual(2);
  return [table[0] as string, ...table.slice(2)].map(mdCells);
}

describe("S-018 AC4 (strict): each session counts once, under the story of the lines counted", () => {
  it(
    "counts the last session line, every run line of a session, and a run's own story",
    () => {
      const dir = project();
      appendLedger(dir, [
        // S-202: a session written twice whose later line is smaller: the last one counts.
        session("sess-r", "S-202", 900),
        session("sess-r", "S-202", 120),
        // S-206: one session with two run lines: both count, with their split by model.
        run("sess-s", "S-206", 5, 0.25, { "model-c": { ...tokens(5), cost_usd: 0.25 } }),
        run("sess-s", "S-206", 6, 0.5, { "model-c": { ...tokens(6), cost_usd: 0.5 } }),
        // A session line with story null and a run line of S-202: the run counts, on S-202 only.
        session("sess-t", null, 3000),
        run("sess-t", "S-202", 9, 0.125),
        // A run line of S-204 and a session line of S-201: the run counts, on S-204 only.
        run("sess-u", "S-204", 3, 0.0625),
        session("sess-u", "S-201", 7000),
        // An unattributed session written twice, smaller the second time: the last one counts.
        session("sess-v", null, 40),
        session("sess-v", null, 15),
      ]);
      const one = spl(dir, "report", "sprint-01");
      expect(one.stderr).toBe("");
      expect(one.status).toBe(0);
      expect(pick(textTable(one.stdout, "Story"), "Sessions", "Tokens", "Est. cost (USD)")).toEqual(
        [
          ["S-201", "2", "1150", "0.5100"],
          ["S-202", "4", "629", "0.1250"],
          ["S-203", "no data", "no data", "no data"],
          ["S-204", "2", "253", "0.0625"],
        ],
      );
      expect(pick(textTable(one.stdout, "Story  Model"), "Model", "Tokens")).toEqual([
        ["S-201", "model-a", "850"],
        ["S-201", "model-b", "300"],
      ]);
      expect(one.stdout).toContain(
        "Unattributed sessions (story: null, whole ledger): 3, tokens: 85 (+1 without tokens)\n",
      );
      const two = spl(dir, "report", "sprint-02", "--format", "md");
      expect(two.status).toBe(0);
      const rows = mdTable(two.stdout, "Stories");
      expect(rows.slice(1).map((r) => [r[0], r[4], r[5], r[6]])).toEqual([
        ["S-203", "no data", "no data", "no data"],
        ["S-205", "1", "no data", "no data"],
        ["S-206", "2", "411", "0.8500"],
        ["S-207", "no data", "no data", "no data"],
      ]);
      expect(mdTable(two.stdout, "Tokens by story and model").slice(1)).toEqual([
        ["S-206", "model-b", "400", "0.1000"],
        ["S-206", "model-c", "11", "0.7500"],
      ]);
      expect(two.stdout).toContain(
        "Sessions with `story: null` in the whole ledger: 3, tokens: 85 (+1 without tokens).",
      );
    },
    TIMEOUT,
  );

  it(
    "keeps the base numbers when no line is added (control for the test above)",
    () => {
      const dir = project();
      const one = spl(dir, "report", "sprint-01");
      expect(one.stdout).toContain(
        `Unattributed sessions (story: null, whole ledger): ${BASE_UNATTRIBUTED}\n`,
      );
      expect(pick(textTable(one.stdout, "Story"), "Sessions", "Tokens")).toEqual([
        ["S-201", "2", "1150"],
        ["S-202", "2", "500"],
        ["S-203", "no data", "no data"],
        ["S-204", "1", "250"],
      ]);
    },
    TIMEOUT,
  );
});

describe("S-018 AC5 (strict): a story whose only ledger lines are passes", () => {
  it(
    "shows 0 gate failures, and no data for sessions, tokens and cost",
    () => {
      const dir = project();
      appendLedger(dir, [
        gate("dod_local", "S-207", true),
        gate("pr_opened", "S-207", true),
        gate("violet", "S-203", true),
      ]);
      const r = spl(dir, "report", "sprint-02");
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      const rows = textTable(r.stdout, "Story");
      expect(pick(rows, "Gate failures")).toEqual([
        ["S-203", "amber: 1"],
        ["S-205", "0"],
        ["S-206", "amber: 2; dod_local: 1"],
        ["S-207", "0"],
      ]);
      const s207 = rows.find((x) => x.Story === "S-207");
      expect([s207?.Sessions, s207?.Tokens, s207?.["Est. cost (USD)"]]).toEqual([
        "no data",
        "no data",
        "no data",
      ]);
    },
    TIMEOUT,
  );
});

describe("S-018 AC6 (strict): a commit that keeps the status is not a move", () => {
  it(
    "counts neither a review round nor rework for edits that leave the status as it was",
    () => {
      const dir = project();
      // S-206: one round, edits while in review, rework, edits while in progress, a second round.
      for (const s of ["refined", "specified", "in_progress", "verified", "in_review"]) {
        edit(dir, "S-206", setStatus(s), `S-206 ${s}`);
      }
      edit(dir, "S-206", (t) => `${t}\n## Notes\n\nReview round 1 notes.\n`, "S-206 notes");
      edit(dir, "S-206", (t) => t.replace("status: in_review", 'status: "in_review"'), "quote");
      edit(dir, "S-206", setStatus("in_progress"), "S-206 back");
      edit(dir, "S-206", (t) => `${t}\nFix notes.\n`, "S-206 fix notes");
      edit(dir, "S-206", setStatus("verified"), "S-206 verified");
      edit(dir, "S-206", setStatus("in_review"), "S-206 in review again");
      edit(dir, "S-206", (t) => `${t}\nRound 2 notes.\n`, "S-206 round 2 notes");
      // S-205 starts in_review: an edit that keeps it there is not a move either.
      edit(dir, "S-205", (t) => `${t}\n## Notes\n\nStill in review.\n`, "S-205 notes");
      const r = spl(dir, "report", "sprint-02");
      expect(r.status).toBe(0);
      expect(pick(textTable(r.stdout, "Story"), "Review rounds", "Rework")).toEqual([
        ["S-203", "0", "0"],
        ["S-205", "0", "0"],
        ["S-206", "2", "1"],
        ["S-207", "0", "0"],
      ]);
    },
    TIMEOUT,
  );
});

describe("S-018 AC2 (strict): Markdown cells", () => {
  it(
    "turns a line break into a space and escapes the punctuation the story lists",
    () => {
      const dir = project();
      const file = storyFile(dir, "S-202");
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace('title: "Bravo story"', 'title: "Bravo\\nsecond line"'),
      );
      appendLedger(dir, [
        run("sess-w", "S-202", 4, 0.002, { "model\nnext": { ...tokens(4), cost_usd: 0.002 } }),
      ]);
      const out = spl(dir, "report", "sprint-01", "--format", "md").stdout;
      const lines = out.split("\n");
      const s201 = lines.find((l) => l.startsWith("| S-201 "));
      expect(s201).toContain("\\*star\\*");
      expect(s201).toContain("\\_under\\_");
      expect(s201).toContain("\\<angle\\>");
      expect(s201).toContain("\\[box\\]");
      expect(s201).toContain("\\~wave");
      const stories = mdTable(out, "Stories");
      expect(stories.map((r) => r.length)).toEqual([10, 10, 10, 10, 10]);
      expect(stories.find((r) => r[0] === "S-202")?.[1]).toBe("Bravo second line");
      const models = mdTable(out, "Tokens by story and model");
      expect(models.slice(1)).toEqual([
        ["S-201", "model-a", "850", "0.3100"],
        ["S-201", "model-b", "300", "0.2000"],
        ["S-202", "model next", "4", "0.0020"],
      ]);
      expect(lines.filter((l) => l.startsWith("next") || l.startsWith("second"))).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "sorts the rows by model name whatever the order of the ledger",
    () => {
      const dir = project();
      appendLedger(dir, [
        run("sess-x", "S-202", 9, 0.03, {
          "model-q": { ...tokens(5), cost_usd: 0.02 },
          "model-d": { ...tokens(4), cost_usd: 0.01 },
        }),
      ]);
      const md = spl(dir, "report", "sprint-01", "--format", "md").stdout;
      expect(mdTable(md, "Tokens by story and model").slice(1)).toEqual([
        ["S-201", "model-a", "850", "0.3100"],
        ["S-201", "model-b", "300", "0.2000"],
        ["S-202", "model-d", "4", "0.0100"],
        ["S-202", "model-q", "5", "0.0200"],
      ]);
      const text = spl(dir, "report", "sprint-01").stdout;
      expect(pick(textTable(text, "Story  Model"), "Model")).toEqual([
        ["S-201", "model-a"],
        ["S-201", "model-b"],
        ["S-202", "model-d"],
        ["S-202", "model-q"],
      ]);
    },
    TIMEOUT,
  );

  it(
    "prints no date of the run",
    () => {
      const dir = project();
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const local = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const utc = now.toISOString().slice(0, 10);
      for (const format of ["md", "text"]) {
        const out = spl(dir, "report", "sprint-01", "--format", format).stdout;
        expect(out).toContain("S-201");
        expect(out, format).not.toContain(utc);
        expect(out, format).not.toContain(local);
      }
    },
    TIMEOUT,
  );
});

describe("S-018 AC7 (strict): a sprint file without a list of story ids", () => {
  it(
    "fails with nothing on stdout when stories is missing or is not a list",
    () => {
      const dir = project();
      const sprints = join(dir, ".sprint", "sprints");
      writeFileSync(join(sprints, "sprint-07.md"), "---\nid: sprint-07\ngoal: No list.\n---\n");
      writeFileSync(
        join(sprints, "sprint-08.md"),
        "---\nid: sprint-08\nstories: { a: S-201 }\n---\n",
      );
      writeFileSync(join(sprints, "sprint-09.md"), "---\nid: sprint-09\nstories:\n---\n");
      for (const id of ["sprint-07", "sprint-08", "sprint-09"]) {
        const r = spl(dir, "report", id);
        expect(r.status, id).not.toBe(0);
        expect(r.stdout, id).toBe("");
        expect(r.stderr, id).toContain(id);
      }
      expect(spl(dir, "report", "sprint-02").status).toBe(0);
    },
    TIMEOUT,
  );
});
