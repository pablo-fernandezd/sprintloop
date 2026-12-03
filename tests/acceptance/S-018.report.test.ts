// Acceptance tests for S-018: the sprint report, `spl report sprint-N`.
// Locked oracle: do not edit while S-018 is in progress.
//
// Every test copies the fixture project (tests/fixtures/locked/S-018/project) to a temp dir, gives
// it a git history with an isolated git config, and runs the built CLI (`dist/cli.js`) on it.
//
// The fixture project:
//   sprint-01 lists S-203, S-201, S-202 (in that order); S-204 has `sprint: 1` and is not listed.
//   sprint-02 lists S-206, S-205, S-203; S-207 has `sprint: 2` and is not listed, and its file is
//   never committed. S-203 has `sprint: 1` and is listed in both sprints.
//   The ledger (21 lines) holds, per story:
//     S-201: session sess-a as a session line (1000 tokens) and a run line (1100 tokens, cost 0.5,
//            model-a 800 / 0.3, model-b 300 / 0.2); run sess-b (50 tokens, cost 0.01, model-a);
//            gate failures dod_local x2, pr_opened x1, and one dod_local pass.
//     S-202: session lines sess-c (300, one unknown field) and sess-d (200).
//     S-203: one amber gate failure, no session.
//     S-204: session sess-i written twice, 100 then 250 tokens.
//     S-205: session sess-g with `tokens: null`.
//     S-206: run sess-h (400 tokens, cost 0.1, model-b); gate failures amber x2, dod_local x1.
//     S-207: nothing.
//     story null: sess-e (70 tokens) and sess-f (`tokens: null`).
//     S-299 (no story file, no sprint): run sess-z, 9999 tokens.
//     one line of an unknown kind.
//   The history built in `buildHistory` gives review rounds and rework:
//     S-201: 3 rounds, rework 2 (from in_review twice); S-202: 1 round, rework 1 (from verified);
//     S-203: 0 and 0, with a commit that changes only its body; S-204: 1 round and 0 rework, with
//     in_progress -> specified -> in_progress on a side branch merged with --no-ff; S-205: first
//     committed as in_review, then merged: 0 and 0; S-206: never moved: 0 and 0.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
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

const TITLE_201 = "Alpha | pipe `tick` back\\slash *star* _under_ <angle> [box] ~wave";
const HEADERS = [
  "Story",
  "Title",
  "Status",
  "Plan",
  "Sessions",
  "Tokens",
  "Est. cost (USD)",
  "Gate failures",
  "Review rounds",
  "Rework",
];

type Row = Record<string, string>;

const SPRINT_01: Row[] = [
  {
    Story: "S-201",
    Title: TITLE_201,
    Status: "merged",
    Plan: "planned",
    Sessions: "2",
    Tokens: "1150",
    "Est. cost (USD)": "0.5100",
    "Gate failures": "dod_local: 2; pr_opened: 1",
    "Review rounds": "3",
    Rework: "2",
  },
  {
    Story: "S-202",
    Title: "Bravo story",
    Status: "done",
    Plan: "planned",
    Sessions: "2",
    Tokens: "500",
    "Est. cost (USD)": "no data",
    "Gate failures": "0",
    "Review rounds": "1",
    Rework: "1",
  },
  {
    Story: "S-203",
    Title: "Charlie story",
    Status: "in_progress",
    Plan: "planned",
    Sessions: "no data",
    Tokens: "no data",
    "Est. cost (USD)": "no data",
    "Gate failures": "amber: 1",
    "Review rounds": "0",
    Rework: "0",
  },
  {
    Story: "S-204",
    Title: "Delta story",
    Status: "merged",
    Plan: "pulled in",
    Sessions: "1",
    Tokens: "250",
    "Est. cost (USD)": "no data",
    "Gate failures": "0",
    "Review rounds": "1",
    Rework: "0",
  },
];

const SPRINT_02: Row[] = [
  SPRINT_01[2] as Row,
  {
    Story: "S-205",
    Title: "Echo story",
    Status: "merged",
    Plan: "planned",
    Sessions: "1",
    Tokens: "no data",
    "Est. cost (USD)": "no data",
    "Gate failures": "0",
    "Review rounds": "0",
    Rework: "0",
  },
  {
    Story: "S-206",
    Title: "Foxtrot story",
    Status: "backlog",
    Plan: "planned",
    Sessions: "1",
    Tokens: "400",
    "Est. cost (USD)": "0.1000",
    "Gate failures": "amber: 2; dod_local: 1",
    "Review rounds": "0",
    Rework: "0",
  },
  {
    Story: "S-207",
    Title: "Golf story",
    Status: "in_review",
    Plan: "pulled in",
    Sessions: "no data",
    Tokens: "no data",
    "Est. cost (USD)": "no data",
    "Gate failures": "no data",
    "Review rounds": "no data",
    Rework: "no data",
  },
];

const MODELS_01 = [
  ["S-201", "model-a", "850", "0.3100"],
  ["S-201", "model-b", "300", "0.2000"],
];
const MODELS_02 = [["S-206", "model-b", "400", "0.1000"]];
const UNATTRIBUTED = "2, tokens: 70 (+1 without tokens)";

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s018-")));
  temps.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function storyFile(dir: string, id: string): string {
  return join(dir, ".sprint", "stories", `${id}.md`);
}

function setStatus(dir: string, id: string, status: string): void {
  const file = storyFile(dir, id);
  writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, `status: ${status}`));
}

function move(dir: string, id: string, ...statuses: string[]): void {
  for (const s of statuses) {
    setStatus(dir, id, s);
    git(dir, "add", storyFile(dir, id));
    git(dir, "commit", "-q", "-m", `chore(${id}): status ${s}`);
  }
}

const FORWARD = ["refined", "specified", "in_progress", "verified", "in_review"];

/** Copies the fixture and commits the history described at the top of this file. */
function buildHistory(): string {
  const dir = temp();
  cpSync(PROJECT, dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A", "--", ".", ":!.sprint/stories/S-207.md");
  git(dir, "commit", "-q", "-m", "initial");
  move(dir, "S-201", ...FORWARD, "in_progress");
  move(dir, "S-202", ...FORWARD.slice(0, 4));
  move(dir, "S-201", "verified", "in_review", "in_progress", "verified", "in_review");
  move(dir, "S-202", "in_progress", "verified", "in_review", "merged", "done");
  move(dir, "S-201", "merged");
  move(dir, "S-203", "refined", "specified", "in_progress");
  appendFileSync(storyFile(dir, "S-203"), "\n## Notes\n\nA body edit, not a move.\n");
  git(dir, "commit", "-q", "-am", "chore(S-203): notes");
  git(dir, "checkout", "-q", "-b", "side");
  move(dir, "S-204", "refined", "specified", "in_progress", "specified", "in_progress");
  move(dir, "S-204", "verified", "in_review", "merged");
  git(dir, "checkout", "-q", "main");
  move(dir, "S-205", "merged");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge side", "side");
  return dir;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function spl(dir: string, ...args: string[]): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    env: GIT_ENV,
    encoding: "utf8",
    timeout: TIMEOUT,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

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

/** The table that follows a `## <heading>` line in Markdown output: its header and rows. */
function mdTable(out: string, heading: string): { header: string[]; rows: string[][] } {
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
  expect(table.length, `table under ## ${heading}`).toBeGreaterThanOrEqual(2);
  expect(table[1]).toMatch(/^\|( ?:?-{3,}:? ?\|)+$/);
  return { header: mdCells(table[0] as string), rows: table.slice(2).map(mdCells) };
}

function mdStories(out: string): Row[] {
  const { header, rows } = mdTable(out, "Stories");
  expect(header).toEqual(HEADERS);
  return rows.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])));
}

/** The rows of a text table whose header line starts with `first`; the last column is free text. */
function textTable(out: string, first: string): { header: string[]; rows: string[][] } {
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`${first}  `));
  expect(start, `text table starting with ${first}`).toBeGreaterThanOrEqual(0);
  const header = (lines[start] as string).trim().split(/ {2,}/);
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length && /^S-\d{3}/.test(lines[i] as string); i++) {
    const parts = (lines[i] as string).split(/ {2,}/);
    const head = parts.slice(0, header.length - 1);
    rows.push([
      ...head,
      parts
        .slice(header.length - 1)
        .join("  ")
        .trimEnd(),
    ]);
  }
  return { header, rows };
}

function textStories(out: string): Row[] {
  const { header, rows } = textTable(out, "Story");
  expect(header).toEqual([...HEADERS.filter((h) => h !== "Title"), "Title"]);
  return rows.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])));
}

describe("S-018 AC1: spl report sprint-N prints the sprint's stories and their numbers", () => {
  it(
    "prints planned and done, tokens, gate failures, review rounds and rework for sprint-01",
    () => {
      const dir = buildHistory();
      const r = spl(dir, "report", "sprint-01");
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Sprint report: sprint-01");
      expect(r.stdout).toContain("Goal: Ship | the `alpha` work");
      expect(r.stdout).toContain("Planned: 3. Pulled in: 1. Done: 3 of 4 (merged or done).");
      expect(textStories(r.stdout)).toEqual(SPRINT_01);
      const models = textTable(r.stdout, "Story  Model");
      expect(models.header).toEqual(["Story", "Model", "Tokens", "Est. cost (USD)"]);
      expect(models.rows).toEqual(MODELS_01);
      expect(r.stdout).toContain(
        `Unattributed sessions (story: null, whole ledger): ${UNATTRIBUTED}`,
      );
    },
    TIMEOUT,
  );

  it(
    "prints sprint-02 with its own stories and numbers",
    () => {
      const dir = buildHistory();
      const r = spl(dir, "report", "sprint-02");
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Sprint report: sprint-02");
      expect(r.stdout).toContain("Planned: 3. Pulled in: 1. Done: 1 of 4 (merged or done).");
      expect(textStories(r.stdout)).toEqual(SPRINT_02);
      expect(textTable(r.stdout, "Story  Model").rows).toEqual(MODELS_02);
      expect(r.stdout).toContain(
        `Unattributed sessions (story: null, whole ledger): ${UNATTRIBUTED}`,
      );
    },
    TIMEOUT,
  );

  it(
    "never counts a story of another sprint, a story with no file, or a line of another story",
    () => {
      const dir = buildHistory();
      const one = spl(dir, "report", "sprint-01").stdout;
      const two = spl(dir, "report", "sprint-02").stdout;
      for (const id of ["S-205", "S-206", "S-207", "S-299"]) expect(one).not.toContain(id);
      for (const id of ["S-201", "S-202", "S-204", "S-299"]) expect(two).not.toContain(id);
      for (const out of [one, two]) {
        expect(out).not.toContain("9999");
        expect(out).not.toContain("9.0000");
      }
    },
    TIMEOUT,
  );

  it(
    "shows no data, not 0, for every story when the ledger is empty or missing",
    () => {
      const dir = buildHistory();
      writeFileSync(join(dir, ".sprint", "ledger.jsonl"), "");
      const empty = spl(dir, "report", "sprint-01", "--format", "md");
      expect(empty.status).toBe(0);
      rmSync(join(dir, ".sprint", "ledger.jsonl"));
      const missing = spl(dir, "report", "sprint-01", "--format", "md");
      expect(missing.status).toBe(0);
      for (const out of [empty.stdout, missing.stdout]) {
        const rows = mdStories(out);
        expect(rows.map((r) => r.Story)).toEqual(["S-201", "S-202", "S-203", "S-204"]);
        for (const row of rows) {
          expect(row.Sessions).toBe("no data");
          expect(row.Tokens).toBe("no data");
          expect(row["Est. cost (USD)"]).toBe("no data");
          expect(row["Gate failures"]).toBe("no data");
        }
        expect(rows.map((r) => [r["Review rounds"], r.Rework])).toEqual([
          ["3", "2"],
          ["1", "1"],
          ["0", "0"],
          ["1", "0"],
        ]);
        expect(mdTable(out, "Tokens by story and model").rows).toEqual([]);
      }
    },
    TIMEOUT,
  );
});

describe("S-018 AC2: --format md writes a stable Markdown report", () => {
  it(
    "holds the same data as Markdown tables for two sprints",
    () => {
      const dir = buildHistory();
      for (const [sprint, rows, models] of [
        ["sprint-01", SPRINT_01, MODELS_01],
        ["sprint-02", SPRINT_02, MODELS_02],
      ] as const) {
        const r = spl(dir, "report", sprint, "--format", "md");
        expect(r.stderr).toBe("");
        expect(r.status).toBe(0);
        expect(r.stdout.startsWith(`# Sprint report: ${sprint}\n`)).toBe(true);
        expect(mdStories(r.stdout)).toEqual(rows);
        const m = mdTable(r.stdout, "Tokens by story and model");
        expect(m.header).toEqual(["Story", "Model", "Tokens", "Est. cost (USD)"]);
        expect(m.rows).toEqual(models);
        expect(r.stdout).toContain("## Unattributed sessions");
      }
    },
    TIMEOUT,
  );

  it(
    "escapes a pipe, a backtick and a backslash so that each table row keeps its columns",
    () => {
      const dir = buildHistory();
      const out = spl(dir, "report", "sprint-01", "--format", "md").stdout;
      const line = out.split("\n").find((l) => l.startsWith("| S-201 "));
      expect(line).toBeDefined();
      expect(line).toContain("\\|");
      expect(line).toContain("\\`");
      expect(line).toContain("\\\\slash");
      expect(mdCells(line as string)).toHaveLength(HEADERS.length);
      expect(mdCells(line as string)[1]).toBe(TITLE_201);
      expect(out).toContain("Ship \\| the \\`alpha\\` work");
    },
    TIMEOUT,
  );

  it(
    "keeps a model name with a pipe in one cell",
    () => {
      const dir = buildHistory();
      const ledger = join(dir, ".sprint", "ledger.jsonl");
      const tokens = { input: 1, output: 1, cache_creation: 1, cache_read: 1, total: 4 };
      appendFileSync(
        ledger,
        `${JSON.stringify({
          kind: "run",
          story: "S-202",
          session_id: "sess-pipe",
          at: "2026-01-08T10:00:00.000Z",
          duration_ms: 5,
          tokens,
          cost_usd: 0.002,
          models: { "model|c`x": { ...tokens, cost_usd: 0.002 } },
        })}\n`,
      );
      const out = spl(dir, "report", "sprint-01", "--format", "md").stdout;
      expect(mdTable(out, "Tokens by story and model").rows).toEqual([
        ...MODELS_01,
        ["S-202", "model|c`x", "4", "0.0020"],
      ]);
      const s202 = mdStories(out).find((r) => r.Story === "S-202");
      expect(s202?.Sessions).toBe("3");
      expect(s202?.Tokens).toBe("504");
      expect(s202?.["Est. cost (USD)"]).toBe("0.0020");
    },
    TIMEOUT,
  );

  it(
    "gives the same bytes on two runs, from any working directory, with no path of the run",
    () => {
      const dir = buildHistory();
      const a = spl(dir, "report", "sprint-01", "--format", "md");
      const b = spl(dir, "report", "sprint-01", "--format", "md");
      const other = temp();
      const c = spl(other, "report", "sprint-01", "--format", "md", "--dir", dir);
      expect(a.status).toBe(0);
      expect(c.status).toBe(0);
      expect(b.stdout).toBe(a.stdout);
      expect(c.stdout).toBe(a.stdout);
      expect(a.stdout).not.toContain(dir);
      expect(a.stdout).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      const text1 = spl(dir, "report", "sprint-02").stdout;
      const text2 = spl(other, "report", "sprint-02", "--dir", dir).stdout;
      expect(text2).toBe(text1);
      expect(text1).not.toContain(dir);
    },
    TIMEOUT,
  );
});

describe("S-018 AC3: planned and pulled-in stories", () => {
  it(
    "sorts by id whatever the order of the sprint's list, and ignores zero padding of N",
    () => {
      const dir = buildHistory();
      const padded = spl(dir, "report", "sprint-01");
      const bare = spl(dir, "report", "sprint-1");
      const wide = spl(dir, "report", "sprint-001");
      expect(bare.status).toBe(0);
      expect(bare.stdout).toBe(padded.stdout);
      expect(wide.stdout).toBe(padded.stdout);
      expect(textStories(padded.stdout).map((r) => r.Story)).toEqual([
        "S-201",
        "S-202",
        "S-203",
        "S-204",
      ]);
    },
    TIMEOUT,
  );

  it(
    "marks a story pulled in only while the list leaves it out",
    () => {
      const dir = buildHistory();
      const file = join(dir, ".sprint", "sprints", "sprint-01.md");
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace("[S-203, S-201, S-202]", "[S-204, S-203]"),
      );
      const r = spl(dir, "report", "sprint-01");
      expect(r.status).toBe(0);
      const rows = textStories(r.stdout);
      expect(rows.map((x) => [x.Story, x.Plan])).toEqual([
        ["S-201", "pulled in"],
        ["S-202", "pulled in"],
        ["S-203", "planned"],
        ["S-204", "planned"],
      ]);
      expect(r.stdout).toContain("Planned: 2. Pulled in: 2. Done: 3 of 4 (merged or done).");
    },
    TIMEOUT,
  );
});

describe("S-018 AC4: tokens per story, each session counted once", () => {
  it(
    "counts a run line and drops the session line with its session_id, for a later session too",
    () => {
      const dir = buildHistory();
      const ledger = join(dir, ".sprint", "ledger.jsonl");
      const tokens = { input: 7, output: 0, cache_creation: 0, cache_read: 0, total: 7 };
      // A second pair for S-202: its session line comes after its run line this time.
      appendFileSync(
        ledger,
        `${[
          {
            kind: "run",
            story: "S-202",
            session_id: "sess-j",
            at: "2026-01-08T10:00:00.000Z",
            duration_ms: 5,
            tokens,
            cost_usd: 0.25,
          },
          {
            session_id: "sess-j",
            story: "S-202",
            reason: "other",
            ended_at: "2026-01-08T10:00:01.000Z",
            duration_s: 1,
            tokens: { ...tokens, input: 70000, total: 70000 },
          },
        ]
          .map((l) => JSON.stringify(l))
          .join("\n")}\n`,
      );
      const rows = textStories(spl(dir, "report", "sprint-01").stdout);
      const s202 = rows.find((r) => r.Story === "S-202");
      expect(s202?.Sessions).toBe("3");
      expect(s202?.Tokens).toBe("507");
      expect(s202?.["Est. cost (USD)"]).toBe("0.2500");
      expect(rows.find((r) => r.Story === "S-201")?.Tokens).toBe("1150");
    },
    TIMEOUT,
  );

  it(
    "counts an unattributed session once and keeps it apart from every story",
    () => {
      const dir = buildHistory();
      appendFileSync(
        join(dir, ".sprint", "ledger.jsonl"),
        `${JSON.stringify({
          session_id: "sess-k",
          story: null,
          reason: "other",
          ended_at: "2026-01-08T10:00:00.000Z",
          duration_s: 3,
          tokens: { input: 5, output: 0, cache_creation: 0, cache_read: 0, total: 5 },
        })}\n`,
      );
      const one = spl(dir, "report", "sprint-01");
      const md = spl(dir, "report", "sprint-02", "--format", "md");
      expect(one.stdout).toContain(
        "Unattributed sessions (story: null, whole ledger): 3, tokens: 75 (+1 without tokens)",
      );
      expect(md.stdout).toContain(
        "Sessions with `story: null` in the whole ledger: 3, tokens: 75 (+1 without tokens).",
      );
      expect(textStories(one.stdout).map((r) => r.Tokens)).toEqual([
        "1150",
        "500",
        "no data",
        "250",
      ]);
    },
    TIMEOUT,
  );

  it(
    "says 0 when the ledger has no session with story null",
    () => {
      const dir = buildHistory();
      const ledger = join(dir, ".sprint", "ledger.jsonl");
      const kept = readFileSync(ledger, "utf8")
        .split("\n")
        .filter((l) => !l.includes('"story":null'))
        .join("\n");
      writeFileSync(ledger, kept);
      const r = spl(dir, "report", "sprint-01");
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Unattributed sessions (story: null, whole ledger): 0\n");
    },
    TIMEOUT,
  );

  it(
    "accepts lines of unknown kinds and unknown fields as no problem",
    () => {
      const dir = buildHistory();
      appendFileSync(
        join(dir, ".sprint", "ledger.jsonl"),
        `${JSON.stringify({ kind: "retro", story: "S-201", tokens: { total: 123456 } })}\n${JSON.stringify(
          {
            kind: "gate",
            gate: "dusk",
            story: "S-202",
            at: "2026-01-08T10:00:00.000Z",
            command: "spl move",
            ok: false,
            manual: false,
            extra: { nested: true },
          },
        )}\n`,
      );
      const r = spl(dir, "report", "sprint-01");
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).not.toContain("123456");
      expect(textStories(r.stdout).find((x) => x.Story === "S-202")?.["Gate failures"]).toBe(
        "dusk: 1",
      );
    },
    TIMEOUT,
  );
});

describe("S-018 AC5: gate failures per story and gate", () => {
  it(
    "counts only failures, on the story and gate of each line",
    () => {
      const dir = buildHistory();
      const ledger = join(dir, ".sprint", "ledger.jsonl");
      const gate = (g: string, story: string, ok: boolean) =>
        JSON.stringify({
          kind: "gate",
          gate: g,
          story,
          at: "2026-01-08T10:00:00.000Z",
          command: "spl check dod",
          ok,
          manual: false,
        });
      appendFileSync(
        ledger,
        `${[gate("pr_opened", "S-201", true), gate("amber", "S-204", true), gate("cobalt", "S-207", false)].join("\n")}\n`,
      );
      const one = textStories(spl(dir, "report", "sprint-01").stdout);
      expect(one.map((r) => r["Gate failures"])).toEqual([
        "dod_local: 2; pr_opened: 1",
        "0",
        "amber: 1",
        "0",
      ]);
      const two = textStories(spl(dir, "report", "sprint-02").stdout);
      expect(two.map((r) => r["Gate failures"])).toEqual([
        "amber: 1",
        "0",
        "amber: 2; dod_local: 1",
        "cobalt: 1",
      ]);
      expect(two.find((r) => r.Story === "S-207")?.Tokens).toBe("no data");
    },
    TIMEOUT,
  );
});

describe("S-018 AC6: review rounds and rework from the story file's history", () => {
  it(
    "counts entries into in_review and moves back to in_progress, and nothing else",
    () => {
      const dir = buildHistory();
      // One more round for S-206 after this: in_review -> verified is not rework,
      // verified -> in_progress is.
      move(dir, "S-206", ...FORWARD, "verified", "in_progress");
      const rows = textStories(spl(dir, "report", "sprint-02").stdout);
      expect(rows.map((r) => [r.Story, r["Review rounds"], r.Rework])).toEqual([
        ["S-203", "0", "0"],
        ["S-205", "0", "0"],
        ["S-206", "1", "1"],
        ["S-207", "no data", "no data"],
      ]);
    },
    TIMEOUT,
  );

  it(
    "ignores a status change that is not committed",
    () => {
      const dir = buildHistory();
      setStatus(dir, "S-202", "in_progress");
      const rows = textStories(spl(dir, "report", "sprint-01").stdout);
      const s202 = rows.find((r) => r.Story === "S-202");
      expect(s202?.Status).toBe("in_progress");
      expect([s202?.["Review rounds"], s202?.Rework]).toEqual(["1", "1"]);
    },
    TIMEOUT,
  );

  it(
    "shows no data for every story and reports the problem in a shallow clone",
    () => {
      const dir = buildHistory();
      const shallow = join(temp(), "clone");
      git(dir, "clone", "-q", "--depth", "1", `file://${dir}`, shallow);
      const r = spl(shallow, "report", "sprint-01", "--format", "md");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/shallow/i);
      const rows = mdStories(r.stdout);
      expect(rows.map((x) => x.Story)).toEqual(["S-201", "S-202", "S-203", "S-204"]);
      for (const row of rows) {
        expect(row["Review rounds"]).toBe("no data");
        expect(row.Rework).toBe("no data");
      }
      expect(rows[0]?.Tokens).toBe("1150");
      expect(r.stdout).toContain("## Problems");
      expect(r.stdout).toMatch(/shallow/i);
    },
    TIMEOUT,
  );

  it(
    "shows no data for every story and reports the problem outside a git repository",
    () => {
      const dir = temp();
      cpSync(PROJECT, dir, { recursive: true });
      const r = spl(dir, "report", "sprint-02");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/git/i);
      const rows = textStories(r.stdout);
      expect(rows.map((x) => x.Story)).toEqual(["S-203", "S-205", "S-206", "S-207"]);
      for (const row of rows) {
        expect(row["Review rounds"]).toBe("no data");
        expect(row.Rework).toBe("no data");
      }
      expect(rows.find((x) => x.Story === "S-206")?.Tokens).toBe("400");
    },
    TIMEOUT,
  );
});

describe("S-018 AC7: errors", () => {
  it(
    "fails with nothing on stdout when the report cannot be made",
    () => {
      const dir = buildHistory();
      const cases: string[][] = [
        ["report", "sprint-9"],
        ["report", "sprint-"],
        ["report", "1"],
        ["report", "S-201"],
        ["report", "sprint-01", "--format", "html"],
        ["report", "sprint-01", "--dir", join(dir, ".sprint")],
      ];
      for (const args of cases) {
        const r = spl(dir, ...args);
        expect(r.status, args.join(" ")).not.toBe(0);
        expect(r.stdout, args.join(" ")).toBe("");
        expect(r.stderr.trim(), args.join(" ")).not.toBe("");
      }
      expect(spl(dir, "report", "sprint-9").stderr).toContain("sprint-9");
    },
    TIMEOUT,
  );

  it(
    "fails with nothing on stdout for two sprint files with one number, or a broken sprint file",
    () => {
      const dir = buildHistory();
      const sprints = join(dir, ".sprint", "sprints");
      writeFileSync(join(sprints, "sprint-1.md"), "---\nid: sprint-1\nstories: [S-201]\n---\n");
      writeFileSync(join(sprints, "sprint-03.md"), "---\nid: sprint-03\nstories: S-201\n---\n");
      writeFileSync(join(sprints, "sprint-04.md"), "no front matter\n");
      writeFileSync(join(sprints, "sprint-05.md"), "---\nid: sprint-05\nstories: [S-2]\n---\n");
      for (const id of ["sprint-01", "sprint-03", "sprint-04", "sprint-05"]) {
        const r = spl(dir, "report", id);
        expect(r.status, id).not.toBe(0);
        expect(r.stdout, id).toBe("");
        expect(r.stderr, id).toContain(id === "sprint-01" ? "sprint-1" : id);
      }
      expect(spl(dir, "report", "sprint-02").status).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "fails with nothing on stdout when the directory has no .sprint/",
    () => {
      const r = spl(temp(), "report", "sprint-01");
      expect(r.status).not.toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain(".sprint");
    },
    TIMEOUT,
  );

  it(
    "prints the report, lists each bad ledger line and exits 1",
    () => {
      const dir = buildHistory();
      const ledger = join(dir, ".sprint", "ledger.jsonl");
      const lines = readFileSync(ledger, "utf8").split("\n").filter(Boolean).length;
      const tokens = { input: 5, output: 0, cache_creation: 0, cache_read: 0, total: 5 };
      const base = {
        kind: "run",
        story: "S-202",
        at: "2026-01-08T10:00:00.000Z",
        duration_ms: 5,
        tokens,
      };
      appendFileSync(
        ledger,
        `{"kind": "run", oops\n${JSON.stringify({ ...base, session_id: "sess-m" })}\n${JSON.stringify(
          { ...base, session_id: "sess-n", cost_usd: 0.02 },
        )}\n`,
      );
      for (const format of ["text", "md"]) {
        const r = spl(dir, "report", "sprint-01", "--format", format);
        expect(r.status, format).toBe(1);
        expect(r.stderr).toContain(`.sprint/ledger.jsonl:${lines + 1}`);
        expect(r.stderr).toContain(`.sprint/ledger.jsonl:${lines + 2}`);
        expect(r.stderr).not.toContain(`.sprint/ledger.jsonl:${lines + 3}`);
        expect(r.stdout).toContain(`.sprint/ledger.jsonl:${lines + 1}`);
        expect(r.stdout).toContain(`.sprint/ledger.jsonl:${lines + 2}`);
        const rows = format === "md" ? mdStories(r.stdout) : textStories(r.stdout);
        const s202 = rows.find((x) => x.Story === "S-202");
        expect(s202?.Sessions).toBe("3");
        expect(s202?.Tokens).toBe("505");
        expect(rows.find((x) => x.Story === "S-201")?.Tokens).toBe("1150");
      }
    },
    TIMEOUT,
  );

  it(
    "prints the report, names a listed story with no valid file and exits 1",
    () => {
      const dir = buildHistory();
      writeFileSync(
        join(dir, ".sprint", "sprints", "sprint-06.md"),
        "---\nid: sprint-06\nstories: [S-298, S-201]\n---\n",
      );
      const r = spl(dir, "report", "sprint-06", "--format", "md");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("S-298");
      expect(r.stdout).toContain("## Problems");
      expect(r.stdout).toContain("S-298");
      expect(mdStories(r.stdout).map((x) => [x.Story, x.Plan])).toEqual([["S-201", "planned"]]);
    },
    TIMEOUT,
  );

  it(
    "prints the report and exits 1 for a listed story whose file is broken, or a ledger that is not a file",
    () => {
      const dir = buildHistory();
      writeFileSync(storyFile(dir, "S-202"), "---\nid: S-202\nstatus: [\n---\n");
      const ledger = join(dir, ".sprint", "ledger.jsonl");
      rmSync(ledger);
      mkdirSync(ledger);
      const r = spl(dir, "report", "sprint-01");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("S-202");
      expect(r.stderr).toContain(".sprint/ledger.jsonl");
      const rows = textStories(r.stdout);
      expect(rows.map((x) => [x.Story, x.Tokens])).toEqual([
        ["S-201", "no data"],
        ["S-203", "no data"],
        ["S-204", "no data"],
      ]);
      expect(r.stdout).toContain("Problems");
    },
    TIMEOUT,
  );
});
