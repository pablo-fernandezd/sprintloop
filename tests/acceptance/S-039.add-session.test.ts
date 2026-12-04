// Acceptance tests for S-039: a cloud session's usage in the ledger, `spl ledger add-session`.
// Locked oracle: do not edit while S-039 is in progress.
//
// Every test copies the fixture project (tests/fixtures/locked/S-039/project) to a temp dir and
// runs the built CLI (`dist/cli.js`) there. The report tests also give it a git history with an
// isolated git config.
//
// The fixture project: stories S-301 (in_progress) and S-302 to S-305 (backlog), all in sprint-01.
// Its ledger holds one session line written by the SessionEnd hook (session hook-k1, story S-302,
// 10 tokens, no cost).
//
// The records (tests/fixtures/locked/S-039/records), made up:
//   plain.json    a record at the top level, with an extra `title` key.
//   wrapped.json  a record under `ccr`, with model and device fields that must not reach the line,
//                 an extra usage count and an extra top-level key next to `ccr`.
// Other records are built by `record()` below.
//
// The JSON Schema (`src/ledger/ledger.schema.json`) is checked with ajv, independent of the code;
// the code's schema is checked through `spl ledger check`.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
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
const FIXTURES = join(ROOT, "tests", "fixtures", "locked", "S-039");
const PROJECT = join(FIXTURES, "project");
const PLAIN = join(FIXTURES, "records", "plain.json");
const WRAPPED = join(FIXTURES, "records", "wrapped.json");
const TIMEOUT = 60_000;

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const PLAIN_LINE = {
  session_id: "session_fixture0001",
  story: "S-302",
  reason: null,
  ended_at: "2026-12-03T21:00:27.795481Z",
  duration_s: null,
  tokens: {
    input: 300,
    output: 129374,
    cache_creation: 566342,
    cache_read: 36077213,
    total: 36773229,
  },
  cost_usd: 14.37295641,
  source: "session-record",
};

const WRAPPED_LINE = {
  session_id: "session_fixture0002",
  story: "S-303",
  reason: null,
  ended_at: "2026-11-30T08:15:00Z",
  duration_s: null,
  tokens: { input: 7, output: 50021, cache_creation: 120000, cache_read: 3400000, total: 3570028 },
  cost_usd: 2.5,
  source: "session-record",
};

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s039-")));
  temps.push(dir);
  return dir;
}

function project(): string {
  const dir = temp();
  cpSync(PROJECT, dir, { recursive: true });
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, env: ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function commitAll(dir: string): void {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "initial");
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function spl(dir: string, args: string[], input?: string): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
    timeout: TIMEOUT,
    ...(input === undefined ? {} : { input }),
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const ledgerFile = (dir: string) => join(dir, ".sprint", "ledger.jsonl");
const ledger = (dir: string) => readFileSync(ledgerFile(dir), "utf8");
const lines = (dir: string) =>
  ledger(dir)
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

interface Usage {
  input_tokens: unknown;
  output_tokens: unknown;
  cache_write_tokens: unknown;
  cache_read_tokens: unknown;
  cost_usd: unknown;
}

/** A made-up session record. */
function record(id: string, counts: [number, number, number, number], cost: number) {
  return {
    id,
    updated_at: "2026-12-01T12:00:00.000Z",
    external_metadata: {
      usage: {
        input_tokens: counts[0],
        output_tokens: counts[1],
        cache_write_tokens: counts[2],
        cache_read_tokens: counts[3],
        cost_usd: cost,
      } as Usage,
    },
  };
}

function writeRecord(dir: string, name: string, value: unknown): string {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

/** Splits a line that is not the record's own: the kind may be written or left out. */
function withoutKind(line: Record<string, unknown>): Record<string, unknown> {
  const { kind, ...rest } = line;
  expect(kind === undefined || kind === "session", `kind ${String(kind)}`).toBe(true);
  return rest;
}

function jsonSchema(): (value: unknown) => boolean {
  const schema = JSON.parse(
    readFileSync(join(ROOT, "src", "ledger", "ledger.schema.json"), "utf8"),
  ) as object;
  // ajv/dist/2020.js is CommonJS: its class is the default export or its `default` property.
  const mod = Ajv2020 as unknown as { default?: typeof Ajv2020 };
  const Ajv = mod.default ?? Ajv2020;
  const validate = new Ajv({ allowUnionTypes: true }).compile(schema);
  return (value) => validate(value) === true;
}

describe("S-039 AC1: a session record becomes exactly one session line", () => {
  it(
    "appends a top-level record's usage under the given story, not the one in progress",
    () => {
      const dir = project();
      const before = ledger(dir);
      const r = spl(dir, ["ledger", "add-session", PLAIN, "--story", "S-302"]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      const after = ledger(dir);
      expect(after.startsWith(before)).toBe(true);
      expect(after.endsWith("\n")).toBe(true);
      expect(after.slice(before.length).split("\n")).toHaveLength(2);
      const all = lines(dir);
      expect(all).toHaveLength(2);
      expect(withoutKind(all[1] as Record<string, unknown>)).toEqual(PLAIN_LINE);
      expect(after).not.toContain("fixture thread");
      const check = spl(dir, ["ledger", "check"]);
      expect(check.status).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "reads a record under ccr from stdin and ignores every other key",
    () => {
      const dir = project();
      const before = ledger(dir);
      const r = spl(
        dir,
        ["ledger", "add-session", "-", "--story", "S-303"],
        readFileSync(WRAPPED, "utf8"),
      );
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      const after = ledger(dir);
      expect(after.startsWith(before)).toBe(true);
      const all = lines(dir);
      expect(all).toHaveLength(2);
      expect(withoutKind(all[1] as Record<string, unknown>)).toEqual(WRAPPED_LINE);
      expect(after.slice(before.length)).not.toMatch(/model|fixture-box|web_search|ccr/);
      expect(spl(dir, ["ledger", "check"]).status).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "records the four counts in their own fields, with their sum as the total",
    () => {
      const dir = project();
      const file = writeRecord(dir, "four", record("session_fixture0004", [1, 20, 300, 4000], 0));
      const r = spl(dir, ["ledger", "add-session", file, "--story", "S-301"]);
      expect(r.status).toBe(0);
      const line = withoutKind(lines(dir)[1] as Record<string, unknown>);
      expect(line.tokens).toEqual({
        input: 1,
        output: 20,
        cache_creation: 300,
        cache_read: 4000,
        total: 4321,
      });
      expect(line.cost_usd).toBe(0);
      expect(line.story).toBe("S-301");
      expect(line.session_id).toBe("session_fixture0004");
    },
    TIMEOUT,
  );
});

describe("S-039 AC2: an input that is not a session record fails closed and writes nothing", () => {
  const base = () => record("session_fixture0005", [1, 2, 3, 4], 0.5);
  const usage = (v: ReturnType<typeof base>) =>
    v.external_metadata.usage as unknown as Record<string, unknown>;
  const cases: [string, () => unknown, RegExp][] = [
    ["not JSON", () => "{oops", /./],
    ["a JSON array", () => "[]", /./],
    ["a JSON string", () => '"session"', /./],
    [
      "no id",
      () => {
        const v = base() as Record<string, unknown>;
        delete v.id;
        return v;
      },
      /\bid\b/,
    ],
    ["an id that is a number", () => ({ ...base(), id: 42 }), /\bid\b/],
    ["an empty id", () => ({ ...base(), id: "" }), /\bid\b/],
    [
      "no external_metadata",
      () => {
        const v = base() as Record<string, unknown>;
        delete v.external_metadata;
        return v;
      },
      /external_metadata|usage/,
    ],
    ["no usage", () => ({ ...base(), external_metadata: {} }), /usage/],
    ["a usage that is null", () => ({ ...base(), external_metadata: { usage: null } }), /usage/],
    [
      "a record under ccr with no usage",
      () => ({ ccr: { ...base(), external_metadata: {} } }),
      /usage/,
    ],
    [
      "a record under ccr with no id",
      () => {
        const v = base() as Record<string, unknown>;
        delete v.id;
        return { ccr: v };
      },
      /\bid\b/,
    ],
  ];
  for (const field of [
    "input_tokens",
    "output_tokens",
    "cache_write_tokens",
    "cache_read_tokens",
  ]) {
    const re = new RegExp(field);
    cases.push([
      `no ${field}`,
      () => {
        const v = base();
        delete usage(v)[field];
        return v;
      },
      re,
    ]);
    cases.push([
      `a negative ${field}`,
      () => {
        const v = base();
        usage(v)[field] = -1;
        return v;
      },
      re,
    ]);
    cases.push([
      `a fractional ${field}`,
      () => {
        const v = base();
        usage(v)[field] = 1.5;
        return v;
      },
      re,
    ]);
    cases.push([
      `a ${field} given as a string`,
      () => {
        const v = base();
        usage(v)[field] = "10";
        return v;
      },
      re,
    ]);
  }
  for (const [what, value] of [
    ["missing", undefined],
    ["negative", -0.01],
    ["a string", "1"],
    ["null", null],
  ] as const) {
    cases.push([
      `a cost_usd that is ${what}`,
      () => {
        const v = base();
        if (value === undefined) delete usage(v).cost_usd;
        else usage(v).cost_usd = value;
        return v;
      },
      /cost_usd/,
    ]);
  }
  for (const value of [
    undefined,
    "2026-12-03T21:00:27+00:00",
    "2026-12-03T21:00:27.000+01:00",
    "2026-12-03 21:00:27Z",
    "2026-12-03",
    "2026-12-03T21:00:27.1234567890Z",
    1764795627,
  ]) {
    cases.push([
      `an updated_at of ${String(value)}`,
      () => {
        const v = base() as Record<string, unknown>;
        if (value === undefined) delete v.updated_at;
        else v.updated_at = value;
        return v;
      },
      /updated_at/,
    ]);
  }

  for (const [name, make, field] of cases) {
    it(
      `rejects ${name}`,
      () => {
        const dir = project();
        const before = ledger(dir);
        const file = writeRecord(dir, "input", make());
        const r = spl(dir, ["ledger", "add-session", file, "--story", "S-302"]);
        expect(r.status).not.toBe(0);
        expect(r.status).not.toBeNull();
        expect(r.stderr).toMatch(field);
        expect(ledger(dir)).toBe(before);
      },
      TIMEOUT,
    );
  }

  it(
    "rejects a bad record on stdin, a missing file and a directory, and creates no ledger",
    () => {
      const dir = project();
      rmSync(ledgerFile(dir));
      const bad = spl(dir, ["ledger", "add-session", "-", "--story", "S-302"], "{}");
      expect(bad.status).not.toBe(0);
      expect(bad.stderr).not.toBe("");
      const missing = spl(dir, [
        "ledger",
        "add-session",
        join(dir, "nope.json"),
        "--story",
        "S-302",
      ]);
      expect(missing.status).not.toBe(0);
      const folder = spl(dir, ["ledger", "add-session", join(dir, ".sprint"), "--story", "S-302"]);
      expect(folder.status).not.toBe(0);
      expect(existsSync(ledgerFile(dir))).toBe(false);
    },
    TIMEOUT,
  );
});

describe("S-039 AC3: the story must be given and must exist", () => {
  const bad: [string, string[]][] = [
    ["no --story, with one story in progress", []],
    ["a story with no file", ["--story", "S-399"]],
    ["a story id that is not one", ["--story", "S-3"]],
    ["an empty story", ["--story", ""]],
  ];
  for (const [name, extra] of bad) {
    it(
      `rejects ${name}`,
      () => {
        const dir = project();
        const before = ledger(dir);
        const r = spl(dir, ["ledger", "add-session", PLAIN, ...extra]);
        expect(r.status).not.toBe(0);
        expect(r.status).not.toBeNull();
        expect(r.stderr).not.toBe("");
        expect(ledger(dir)).toBe(before);
      },
      TIMEOUT,
    );
  }
});

/** The rows of the text story table: Story, Sessions, Tokens, Est. cost. */
function textRows(out: string): Map<string, [string, string, string]> {
  const all = out.split("\n");
  const start = all.findIndex((l) => l.startsWith("Story  "));
  expect(start).toBeGreaterThanOrEqual(0);
  const header = (all[start] as string).trim().split(/ {2,}/);
  const at = (h: string) => header.indexOf(h);
  const rows = new Map<string, [string, string, string]>();
  for (let i = start + 1; i < all.length && /^S-\d{3}/.test(all[i] as string); i++) {
    const cells = (all[i] as string).split(/ {2,}/);
    rows.set(cells[0] as string, [
      cells[at("Sessions")] as string,
      cells[at("Tokens")] as string,
      cells[at("Est. cost (USD)")] as string,
    ]);
  }
  return rows;
}

/** The rows of the Markdown story table, by the same columns. */
function mdRows(out: string): Map<string, [string, string, string]> {
  const all = out.split("\n");
  const start = all.indexOf("## Stories");
  expect(start).toBeGreaterThanOrEqual(0);
  const table = all
    .slice(start + 1)
    .filter((l, i, a) => l.startsWith("|") && a.slice(0, i).every((x) => !x.startsWith("## ")));
  const split = (l: string) =>
    l
      .split(/(?<!\\)\|/)
      .slice(1, -1)
      .map((c) => c.trim());
  const header = split(table[0] as string);
  const rows = new Map<string, [string, string, string]>();
  for (const l of table.slice(2)) {
    const c = split(l);
    rows.set(c[0] as string, [
      c[header.indexOf("Sessions")] as string,
      c[header.indexOf("Tokens")] as string,
      c[header.indexOf("Est. cost (USD)")] as string,
    ]);
  }
  return rows;
}

/** The story ids named on the lines that speak of session records, outside the story table. */
function recordStories(out: string): string[] {
  const ids = new Set<string>();
  for (const l of out.split("\n")) {
    if (l.startsWith("|") || /^S-\d{3}/.test(l)) continue;
    if (!/session[ -]records?/i.test(l)) continue;
    for (const m of l.matchAll(/S-\d{3}/g)) ids.add(m[0]);
  }
  return [...ids].sort();
}

function add(dir: string, story: string, value: unknown, name: string): void {
  const file = typeof value === "string" ? value : writeRecord(dir, name, value);
  const r = spl(dir, ["ledger", "add-session", file, "--story", story]);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
}

describe("S-039 AC4: the report counts session records and says which stories they cover", () => {
  it(
    "takes tokens from the total and cost from cost_usd, once per session",
    () => {
      const dir = project();
      // S-301: one record. S-302: the hook's line only. S-303: two records of two sessions.
      add(dir, "S-301", PLAIN, "");
      add(dir, "S-303", WRAPPED, "");
      add(dir, "S-303", record("session_fixture0003", [10, 20, 30, 40], 0.25), "r3");
      // S-304: a run and a record of the same session: the run counts, its cost once.
      appendFileSync(
        ledgerFile(dir),
        `${JSON.stringify({
          kind: "run",
          story: "S-304",
          session_id: "shared-1",
          at: "2026-12-01T10:00:00.000Z",
          duration_ms: 1000,
          tokens: { input: 100, output: 200, cache_creation: 300, cache_read: 400, total: 1000 },
          cost_usd: 0.5,
        })}\n`,
      );
      add(dir, "S-304", record("shared-1", [1000, 1000, 1000, 2000], 2), "r4");
      // S-305: a hook line without cost and a record of another session.
      appendFileSync(
        ledgerFile(dir),
        `${JSON.stringify({
          session_id: "hook-k2",
          story: "S-305",
          reason: "other",
          ended_at: "2026-12-01T09:00:00.000Z",
          duration_s: 5,
          tokens: { input: 10, output: 10, cache_creation: 10, cache_read: 10, total: 40 },
        })}\n`,
      );
      add(dir, "S-305", record("session_fixture0006", [10, 10, 20, 20], 0.125), "r5");
      expect(spl(dir, ["ledger", "check"]).status).toBe(0);
      commitAll(dir);

      const expected = new Map([
        ["S-301", ["1", "36773229", "14.3730"]],
        ["S-302", ["1", "10", "no data"]],
        ["S-303", ["2", "3570128", "2.7500"]],
        ["S-304", ["1", "1000", "0.5000"]],
        ["S-305", ["2", "100", "0.1250"]],
      ]);
      const text = spl(dir, ["report", "sprint-01"]);
      expect(text.stderr).toBe("");
      expect(text.status).toBe(0);
      expect(textRows(text.stdout)).toEqual(expected);
      expect(recordStories(text.stdout)).toEqual(["S-301", "S-303", "S-305"]);
      expect(
        text.stdout.split("\n").some((l) => /cost/i.test(l) && /session record/i.test(l)),
      ).toBe(true);

      const md = spl(dir, ["report", "sprint-01", "--format", "md"]);
      expect(md.status).toBe(0);
      expect(mdRows(md.stdout)).toEqual(expected);
      expect(recordStories(md.stdout)).toEqual(["S-301", "S-303", "S-305"]);
    },
    TIMEOUT,
  );

  it(
    "names no story when no counted line is a session record",
    () => {
      const dir = project();
      add(dir, "S-303", record("other-run", [1, 1, 1, 1], 1), "r");
      // The record is not counted: the same session has a run line.
      appendFileSync(
        ledgerFile(dir),
        `${JSON.stringify({
          kind: "run",
          story: "S-303",
          session_id: "other-run",
          at: "2026-12-01T10:00:00.000Z",
          duration_ms: 1,
          tokens: { input: 1, output: 0, cache_creation: 0, cache_read: 0, total: 1 },
          cost_usd: 0.001,
        })}\n`,
      );
      commitAll(dir);
      const r = spl(dir, ["report", "sprint-01"]);
      expect(r.status).toBe(0);
      expect(recordStories(r.stdout)).toEqual([]);
      expect(textRows(r.stdout).get("S-303")).toEqual(["1", "1", "0.0010"]);
      expect(textRows(r.stdout).get("S-302")).toEqual(["1", "10", "no data"]);
    },
    TIMEOUT,
  );
});

describe("S-039 AC5: recording a session again replaces its counts", () => {
  const small = record("session_fixture0009", [10, 20, 30, 40], 1);
  const large = record("session_fixture0009", [100, 200, 300, 300], 3);
  for (const [order, first, second, want] of [
    ["smaller then larger", small, large, ["1", "900", "3.0000"]],
    ["larger then smaller", large, small, ["1", "100", "1.0000"]],
  ] as const) {
    it(
      `counts the last of two records of one session (${order})`,
      () => {
        const dir = project();
        add(dir, "S-304", first, "first");
        add(dir, "S-304", second, "second");
        expect(lines(dir)).toHaveLength(3);
        add(dir, "S-304", record("session_fixture0010", [1, 1, 1, 2], 0.5), "third");
        commitAll(dir);
        const r = spl(dir, ["report", "sprint-01"]);
        expect(r.status).toBe(0);
        const [sessions, tokens, cost] = want;
        expect(textRows(r.stdout).get("S-304")).toEqual([
          String(Number(sessions) + 1),
          String(Number(tokens) + 5),
          (Number(cost) + 0.5).toFixed(4),
        ]);
      },
      TIMEOUT,
    );
  }
});

describe("S-039 AC6: both schemas accept cost_usd and source on a session line", () => {
  const hook = {
    session_id: "hook-x",
    story: "S-302",
    reason: "other",
    ended_at: "2026-12-01T09:00:00.000Z",
    duration_s: 5,
    tokens: { input: 1, output: 1, cache_creation: 1, cache_read: 1, total: 4 },
  };
  const cases: [string, Record<string, unknown>, boolean][] = [
    ["a hook line", hook, true],
    ["a hook line with kind", { kind: "session", ...hook }, true],
    ["a record line", { kind: "session", ...hook, cost_usd: 1.25, source: "session-record" }, true],
    ["a record line without kind", { ...hook, cost_usd: 0, source: "anything" }, true],
    ["cost only", { ...hook, cost_usd: 3 }, true],
    ["source only", { ...hook, source: "" }, true],
    ["a negative cost", { ...hook, cost_usd: -0.5, source: "session-record" }, false],
    ["a negative cost with kind", { kind: "session", ...hook, cost_usd: -1 }, false],
    ["a cost given as a string", { ...hook, cost_usd: "1" }, false],
    ["a null cost", { ...hook, cost_usd: null }, false],
    ["a source that is a number", { ...hook, source: 7 }, false],
    ["a null source", { ...hook, source: null }, false],
  ];
  const valid = jsonSchema();
  for (const [name, line, ok] of cases) {
    it(
      `${ok ? "accepts" : "rejects"} ${name} in both schemas`,
      () => {
        expect(valid(line)).toBe(ok);
        const dir = project();
        writeFileSync(ledgerFile(dir), `${JSON.stringify(line)}\n`);
        const r = spl(dir, ["ledger", "check"]);
        expect(r.status).toBe(ok ? 0 : 1);
      },
      TIMEOUT,
    );
  }

  it(
    "says in the published schema that add-session writes session lines too",
    () => {
      const schema = readFileSync(join(ROOT, "src", "ledger", "ledger.schema.json"), "utf8");
      expect(schema).toContain("add-session");
    },
    TIMEOUT,
  );
});
