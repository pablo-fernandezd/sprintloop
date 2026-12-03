// Stricter acceptance tests for S-017, written by the clean-context reviewer of PR #75 under
// ADR 0008. They assert only what AC2, AC3, AC5 and AC6 already say:
//   - AC5/AC6: `spl ledger check` (the code's reader) gives the published schema's verdict on each
//     line: a line of a known kind missing a required field, or with a field of the wrong type, is
//     reported; a line with no `kind` is read as a session line; unknown fields (nested ones too)
//     and unknown kinds are accepted. The locked tests check the verdicts with ajv only, and hand
//     the reader a single invalid known-kind line.
//   - AC5: every line the code writes matches the schema, also when the counts it sums leave the
//     safe-integer range.
//   - AC2: the message names the problem (the locked tests only ask for a non-empty stderr), and
//     a second story in progress whose file does not parse still counts as a second story.
//   - AC3: the lines of `spl check dod` carry the time (the locked tests check it for spl move).
// Every test copies the locked fixtures of S-017 to a temp dir (read-only use; no new fixture
// folder) and runs the built CLI. Every git call runs with an isolated config.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const CLI = join(ROOT, "dist", "cli.js");
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-017");
const PROJECT = join(FIXTURES, "project");
const RESULT = join(FIXTURES, "runs", "result.json");
const LEGACY = join(FIXTURES, "legacy", "session-lines.jsonl");
const SCHEMA_FILE = join(ROOT, "src", "ledger", "ledger.schema.json");
const TIMEOUT = 60_000;

const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

type Json = Record<string, unknown>;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

type AjvClass = new (options: object) => { compile(schema: object): (value: unknown) => boolean };

function validator(): (line: unknown) => boolean {
  // ajv/dist/2020.js is CommonJS: its class is the default export or its `default` property.
  const mod = Ajv2020 as unknown as AjvClass & { default?: AjvClass };
  const Ajv = mod.default ?? mod;
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true, logger: false });
  const validate = ajv.compile(JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as Json);
  return (line: unknown) => validate(line) === true;
}

function mustGit(dir: string, ...args: string[]): void {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
}

/** A temp copy of the locked fixture project, as the locked tests build it. */
function project(statuses: Record<string, string> = {}): string {
  const dir = tempDir("spl-s017-strict-");
  cpSync(PROJECT, dir, { recursive: true });
  for (const [story, status] of Object.entries(statuses)) {
    const file = join(dir, ".sprint", "stories", `${story}.md`);
    const text = readFileSync(file, "utf8");
    const next = text.replace(/^status: .*$/m, `status: ${status}`);
    expect(next).not.toBe(text);
    writeFileSync(file, next);
  }
  mustGit(dir, "init", "-q");
  mustGit(dir, "add", "-A", "--", ".", ":(exclude)tests");
  mustGit(dir, "commit", "-q", "-m", "chore: base");
  mustGit(dir, "add", "--", "tests/acceptance/S-101.alpha.txt");
  mustGit(dir, "commit", "-q", "-m", "test(S-101): lock acceptance tests");
  mustGit(dir, "add", "--", "tests/acceptance/S-102.beta.txt");
  mustGit(dir, "commit", "-q", "-m", "test(S-102): lock acceptance tests");
  return dir;
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function spl(dir: string, args: string[], input = ""): Run {
  const r = spawnSync(process.execPath, [CLI, ...args, "--dir", dir], {
    cwd: dir,
    encoding: "utf8",
    input,
    env: { ...GIT_ENV, PATH: process.env.PATH ?? "" },
    timeout: TIMEOUT,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const ledgerFile = (dir: string) => join(dir, ".sprint", "ledger.jsonl");
const ledgerText = (dir: string) =>
  existsSync(ledgerFile(dir)) ? readFileSync(ledgerFile(dir), "utf8") : "";

/** Every line of the ledger, parsed (each must be JSON). */
function ledgerLines(dir: string): unknown[] {
  const text = ledgerText(dir);
  if (text === "") return [];
  return text
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
}

const without = (line: Json, key: string): Json => {
  const copy = { ...line };
  delete copy[key];
  return copy;
};

// ---------------------------------------------------------------------------------------------

const TOKENS = { input: 1, output: 2, cache_creation: 3, cache_read: 4, total: 10 };
const MODEL = { ...TOKENS, cost_usd: 0.1 };
const SESSION: Json = {
  kind: "session",
  session_id: "s-1",
  story: "S-101",
  reason: "other",
  ended_at: "2026-12-03T10:00:00.000Z",
  duration_s: 12,
  tokens: TOKENS,
};
const LEGACY_SESSION = without(SESSION, "kind");
const RUN: Json = {
  kind: "run",
  story: "S-102",
  session_id: "r-1",
  at: "2026-12-03T10:00:00.000Z",
  duration_ms: 1500,
  tokens: TOKENS,
  cost_usd: 0.25,
};
const GATE: Json = {
  kind: "gate",
  gate: "dod_local",
  story: "S-103",
  at: "2026-12-03T10:00:00.000Z",
  command: "spl check dod",
  ok: false,
  manual: false,
};

/** Lines the published schema accepts: unknown fields everywhere, unknown kinds, S-014's lines. */
function validLines(): unknown[] {
  const legacy = readFileSync(LEGACY, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as unknown);
  return [
    ...legacy,
    SESSION,
    LEGACY_SESSION,
    { ...LEGACY_SESSION, story: null, reason: null, duration_s: null, tokens: null },
    { ...SESSION, note: "later field", tokens: { ...TOKENS, reasoning: 5 } },
    { ...LEGACY_SESSION, extra: { nested: [1, 2] } },
    RUN,
    { ...RUN, is_error: true, num_turns: 3, effort: "high", models: { a: MODEL, b: MODEL } },
    { ...RUN, model: "some-model", models: { a: { ...MODEL, web_search: 2 } } },
    { ...RUN, tokens: { ...TOKENS, reasoning: 1 } },
    GATE,
    { ...GATE, command: "spl move", from: "refined", to: "specified", details: ["x"] },
    { kind: "review", round: 2, story: "S-101" },
    { kind: "constructor" },
    { kind: "toString", value: 1 },
    { kind: "hasOwnProperty" },
    { kind: "__proto__" },
  ];
}

/** Lines of a known kind that miss a required field (the lists of the locked AC5 test). */
function missingLines(): unknown[] {
  const lines: unknown[] = [];
  const required: Array<[Json, string[]]> = [
    [SESSION, ["session_id", "story", "reason", "ended_at", "duration_s", "tokens"]],
    [LEGACY_SESSION, ["session_id", "story", "reason", "ended_at", "duration_s", "tokens"]],
    [RUN, ["kind", "story", "session_id", "at", "duration_ms", "tokens", "cost_usd"]],
    [GATE, ["kind", "gate", "story", "at", "command", "ok", "manual"]],
  ];
  for (const [line, keys] of required) for (const key of keys) lines.push(without(line, key));
  for (const key of Object.keys(TOKENS)) {
    lines.push({ ...SESSION, tokens: without(TOKENS, key) });
    lines.push({ ...LEGACY_SESSION, tokens: without(TOKENS, key) });
    lines.push({ ...RUN, tokens: without(TOKENS, key) });
  }
  return lines;
}

/**
 * Lines whose verdict is the published schema's, whatever it is: fields of another type or range
 * (the reader must agree with the schema on each, AC5 and AC6).
 */
function typedLines(): unknown[] {
  const lines: unknown[] = [];
  for (const key of Object.keys(TOKENS)) lines.push({ ...RUN, models: { m: without(MODEL, key) } });
  lines.push(
    { ...SESSION, story: "S-1" },
    { ...LEGACY_SESSION, story: "E1" },
    { ...SESSION, duration_s: -1 },
    { ...LEGACY_SESSION, duration_s: 1.5 },
    { ...SESSION, ended_at: "yesterday" },
    { ...LEGACY_SESSION, ended_at: "2026-12-03T10:00:00+01:00" },
    { ...SESSION, tokens: { ...TOKENS, input: -1 } },
    { ...SESSION, reason: 3 },
    { ...LEGACY_SESSION, session_id: 7 },
    { ...RUN, story: null },
    { ...RUN, story: "E1" },
    { ...RUN, tokens: null },
    { ...RUN, tokens: { ...TOKENS, output: 1.5 } },
    { ...RUN, tokens: { ...TOKENS, total: 2 ** 53 } },
    { ...RUN, cost_usd: -0.01 },
    { ...RUN, cost_usd: "0.25" },
    { ...RUN, duration_ms: 2.5 },
    { ...RUN, session_id: "" },
    { ...RUN, at: "2026-12-03" },
    { ...RUN, effort: "" },
    { ...RUN, effort: 3 },
    { ...RUN, is_error: "yes" },
    { ...RUN, num_turns: -1 },
    { ...RUN, models: [MODEL] },
    { ...RUN, models: { m: without(MODEL, "cost_usd") } },
    { ...RUN, models: { m: { ...MODEL, cost_usd: -1 } } },
    { ...RUN, models: { m: null } },
    { ...GATE, ok: "no" },
    { ...GATE, gate: "" },
    { ...GATE, command: "" },
    { ...GATE, manual: "false" },
    { ...GATE, story: null },
    { ...GATE, at: 1764756000000 },
    { ...GATE, from: 1 },
    { ...GATE, to: null },
    { ...RUN, kind: "" },
    { ...RUN, kind: 3 },
    { ...SESSION, kind: null },
    [RUN],
    "text",
    3,
    null,
  );
  return lines;
}

/** Writes the lines, runs `spl ledger check`, and returns the line numbers it reports. */
function reportedLines(dir: string, lines: unknown[]): { run: Run; numbers: number[] } {
  writeFileSync(ledgerFile(dir), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const run = spl(dir, ["ledger", "check"]);
  const numbers = `${run.stdout}\n${run.stderr}`
    .split("\n")
    .filter((l) => l.includes("ledger.jsonl"))
    .map((l) => /\bline (\d+)\b/.exec(l)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number);
  return { run, numbers: [...new Set(numbers)].sort((a, b) => a - b) };
}

describe("S-017 strict AC5/AC6: spl ledger check gives the published schema's verdict on each line", () => {
  it("the corpus holds valid lines, lines missing a required field, and lines the schema rejects", () => {
    const valid = validator();
    for (const line of validLines()) expect(valid(line), JSON.stringify(line)).toBe(true);
    for (const line of missingLines()) expect(valid(line), JSON.stringify(line)).toBe(false);
    expect(typedLines().filter((line) => !valid(line)).length).toBeGreaterThan(30);
  });

  it(
    "accepts a ledger of valid lines: unknown fields at any depth, unknown kinds, lines without a kind",
    () => {
      const dir = project();
      const { run, numbers } = reportedLines(dir, validLines());
      expect(run.code, `${run.stdout}${run.stderr}`).toBe(0);
      expect(numbers).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "reports exactly the lines the published schema rejects, each with its number",
    () => {
      const dir = project();
      const valid = validator();
      const good = validLines();
      const other = [...missingLines(), ...typedLines()];
      // Interleave: one valid line, then one other line, and so on, then the rest.
      const lines: unknown[] = [];
      for (let i = 0; i < Math.max(good.length, other.length); i++) {
        if (i < good.length) lines.push(good[i]);
        if (i < other.length) lines.push(other[i]);
      }
      const expected = lines.flatMap((line, i) => (valid(line) ? [] : [i + 1]));
      expect(expected.length).toBeGreaterThan(60);
      const { run, numbers } = reportedLines(dir, lines);
      expect(run.code).toBe(1);
      expect(numbers).toEqual(expected);
    },
    TIMEOUT,
  );

  it(
    "reads a line without kind as a session line, line by line",
    () => {
      const dir = project();
      const keys = ["session_id", "story", "reason", "ended_at", "duration_s", "tokens"];
      for (const key of keys) {
        const { run, numbers } = reportedLines(dir, [LEGACY_SESSION, without(LEGACY_SESSION, key)]);
        expect(run.code, `without ${key}`).toBe(1);
        expect(numbers, `without ${key}`).toEqual([2]);
      }
    },
    TIMEOUT,
  );
});

describe("S-017 strict AC5: every line the code writes matches the schema, at the edges too", () => {
  it(
    "add-run whose token counts sum past 2^53 - 1 leaves only valid lines",
    () => {
      const dir = project({ "S-101": "in_progress" });
      const base = JSON.parse(readFileSync(RESULT, "utf8")) as Json;
      const big = 2 ** 52;
      const usage = {
        input_tokens: big,
        output_tokens: big,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      };
      spl(dir, ["ledger", "add-run", "-"], JSON.stringify({ ...base, usage }));
      const valid = validator();
      expect(ledgerLines(dir).length).toBeLessThanOrEqual(1);
      for (const line of ledgerLines(dir)) expect(valid(line), JSON.stringify(line)).toBe(true);
    },
    TIMEOUT,
  );

  it(
    "the SessionEnd hook with a transcript whose sums pass 2^53 - 1 leaves only valid lines",
    () => {
      const dir = project({ "S-102": "in_progress" });
      const transcript = join(tempDir("spl-s017-strict-t-"), "session.jsonl");
      const entry = (id: string) =>
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-03T10:00:00.000Z",
          message: {
            id,
            usage: {
              input_tokens: 2 ** 52,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          },
        });
      writeFileSync(transcript, `${entry("m1")}\n${entry("m2")}\n`);
      spawnSync(process.execPath, [CLI, "hook", "session-end"], {
        cwd: dir,
        encoding: "utf8",
        input: JSON.stringify({
          session_id: "hook-session",
          transcript_path: transcript,
          cwd: dir,
          hook_event_name: "SessionEnd",
          reason: "other",
        }),
        env: { ...GIT_ENV, PATH: process.env.PATH ?? "", CLAUDE_PROJECT_DIR: dir },
        timeout: TIMEOUT,
      });
      const valid = validator();
      for (const line of ledgerLines(dir)) expect(valid(line), JSON.stringify(line)).toBe(true);
    },
    TIMEOUT,
  );
});

describe("S-017 strict AC2: add-run's message names the problem", () => {
  it(
    "names the story problem and the field of the input that is wrong",
    () => {
      const none = project({ "S-101": "specified" });
      const two = project({ "S-101": "in_progress", "S-102": "in_progress" });
      const base = JSON.parse(readFileSync(RESULT, "utf8")) as Json;
      const usage = base.usage as Json;
      const cases: Array<[string, string, string[], string, RegExp]> = [
        ["no story in progress", none, [RESULT], "", /in_progress|--story/],
        ["two stories in progress", two, [RESULT], "", /in_progress|--story/],
        ["an unknown story", two, [RESULT, "--story", "S-199"], "", /S-199/],
        ["a malformed id", two, [RESULT, "--story", "S-1"], "", /S-1\b/],
        [
          "no session_id",
          two,
          ["-", "--story", "S-101"],
          JSON.stringify(without(base, "session_id")),
          /session_id/,
        ],
        [
          "no duration_ms",
          two,
          ["-", "--story", "S-101"],
          JSON.stringify(without(base, "duration_ms")),
          /duration_ms/,
        ],
        [
          "no total_cost_usd",
          two,
          ["-", "--story", "S-101"],
          JSON.stringify(without(base, "total_cost_usd")),
          /total_cost_usd/,
        ],
        [
          "a negative count",
          two,
          ["-", "--story", "S-101"],
          JSON.stringify({ ...base, usage: { ...usage, cache_read_input_tokens: -1 } }),
          /cache_read/,
        ],
        [
          "a malformed modelUsage",
          two,
          ["-", "--story", "S-101"],
          JSON.stringify({ ...base, modelUsage: [1] }),
          /modelUsage/,
        ],
        [
          "two results",
          two,
          ["-", "--story", "S-101"],
          JSON.stringify([base, { ...base, session_id: "second" }]),
          /result/,
        ],
      ];
      for (const [name, dir, args, input, pattern] of cases) {
        const r = spl(dir, ["ledger", "add-run", ...args], input);
        expect(r.code, name).toBe(1);
        expect(r.stderr, name).toMatch(pattern);
      }
      expect(existsSync(ledgerFile(none))).toBe(false);
      expect(existsSync(ledgerFile(two))).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "does not guess past a second story in progress whose file does not parse",
    () => {
      const dir = project({ "S-101": "in_progress", "S-102": "in_progress" });
      const file = join(dir, ".sprint", "stories", "S-102.md");
      const text = readFileSync(file, "utf8");
      const broken = text.replace("sprint: 1", "sprint: soon");
      expect(broken).not.toBe(text);
      writeFileSync(file, broken);
      const r = spl(dir, ["ledger", "add-run", RESULT]);
      expect(r.code).not.toBe(0);
      expect(r.code).not.toBeNull();
      expect(r.stderr.trim()).not.toBe("");
      expect(existsSync(ledgerFile(dir))).toBe(false);
    },
    TIMEOUT,
  );
});

describe("S-017 strict AC3: spl check dod records the time of each failure", () => {
  it(
    "each line's at is the time of the run that failed",
    () => {
      const dir = project({ "S-101": "in_progress", "S-102": "in_progress" });
      writeFileSync(join(dir, "trip-done"), "");
      const times: Array<[number, number]> = [];
      for (const story of ["S-102", "S-101"]) {
        const before = Date.now();
        expect(spl(dir, ["check", "dod", story]).code).toBe(1);
        times.push([before, Date.now()]);
      }
      const lines = ledgerLines(dir) as Json[];
      expect(lines.map((l) => l.story)).toEqual(["S-102", "S-101"]);
      lines.forEach((line, i) => {
        const [before, after] = times[i] as [number, number];
        expect(line.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        const ms = Date.parse(line.at as string);
        expect(ms).toBeGreaterThanOrEqual(before - 1000);
        expect(ms).toBeLessThanOrEqual(after + 1000);
      });
    },
    TIMEOUT,
  );
});
