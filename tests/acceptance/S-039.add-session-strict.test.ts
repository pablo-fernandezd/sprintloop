// Stricter acceptance tests for S-039, written by the pull request's clean-context reviewer under
// ADR 0008 (docs/adr/0008-reviewers-may-strengthen-the-oracle.md). Each test asserts only what the
// story's acceptance criteria already require, and kills a mutant that the locked tests in
// S-039.add-session.test.ts let through. Locked oracle once committed.
//
// It reuses the locked fixture project (tests/fixtures/locked/S-039/project): stories S-301
// (in_progress) and S-302 to S-305 (backlog), all in sprint-01; its ledger holds one SessionEnd
// hook line (session hook-k1, story S-302, 10 tokens, no cost). Every record here is made up.
//
// Mutants killed (review of #107): the wrapper's own id or usage used instead of the record under
// ccr (M18, M19), an array's first element taken as the record (M20), the record's id normalised
// (M66), an updated_at with 7 to 9 fractional digits refused (M23), a cost_usd of 0 shown as no
// data (M46), a story with a session record followed by a hook or run session left out of the note
// (M50, M55), a session line of another source named as a session record (M51, M56), and the
// latest updated_at kept instead of the last line in the ledger (M42).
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
const PROJECT = join(ROOT, "tests", "fixtures", "locked", "S-039", "project");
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

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function project(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-s039-strict-")));
  temps.push(dir);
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

function spl(dir: string, args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
    timeout: TIMEOUT,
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

/** A made-up session record. */
function record(
  id: string,
  counts: [number, number, number, number],
  cost: number,
  updatedAt = "2026-12-01T12:00:00.000Z",
) {
  return {
    id,
    updated_at: updatedAt,
    external_metadata: {
      usage: {
        input_tokens: counts[0],
        output_tokens: counts[1],
        cache_write_tokens: counts[2],
        cache_read_tokens: counts[3],
        cost_usd: cost,
      },
    },
  };
}

let seq = 0;
function writeRecord(dir: string, value: unknown): string {
  const file = join(dir, `record-${seq++}.json`);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function add(dir: string, story: string, value: unknown): void {
  const r = spl(dir, ["ledger", "add-session", writeRecord(dir, value), "--story", story]);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
}

function append(dir: string, line: Record<string, unknown>): void {
  appendFileSync(ledgerFile(dir), `${JSON.stringify(line)}\n`);
}

/** The rows of the text story table: Sessions, Tokens, Est. cost, by story id. */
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

function reports(dir: string): { text: string; md: string } {
  commitAll(dir);
  const text = spl(dir, ["report", "sprint-01"]);
  expect(text.stderr).toBe("");
  expect(text.status).toBe(0);
  const md = spl(dir, ["report", "sprint-01", "--format", "md"]);
  expect(md.stderr).toBe("");
  expect(md.status).toBe(0);
  return { text: text.stdout, md: md.stdout };
}

describe("S-039 AC1/AC2 (strict): the record is the object under ccr, and only that", () => {
  it(
    "takes the record under ccr even when the wrapper has an id, updated_at and usage of its own",
    () => {
      const dir = project();
      const before = ledger(dir);
      const wrapper = {
        ...record("session_decoy_top", [9000, 9000, 9000, 9000], 9, "2026-01-02T03:04:05Z"),
        ccr: record("session_Fixture0021", [1, 2, 3, 4], 0.5, "2026-12-02T10:00:00.25Z"),
      };
      add(dir, "S-302", wrapper);
      const after = ledger(dir);
      expect(after.startsWith(before)).toBe(true);
      expect(after.slice(before.length)).not.toContain("decoy");
      const all = lines(dir);
      expect(all).toHaveLength(2);
      const { kind, ...line } = all[1] as Record<string, unknown>;
      expect(kind === undefined || kind === "session").toBe(true);
      expect(line).toEqual({
        session_id: "session_Fixture0021",
        story: "S-302",
        reason: null,
        ended_at: "2026-12-02T10:00:00.25Z",
        duration_s: null,
        tokens: { input: 1, output: 2, cache_creation: 3, cache_read: 4, total: 10 },
        cost_usd: 0.5,
        source: "session-record",
      });
    },
    TIMEOUT,
  );

  const usage = record("x", [1, 2, 3, 4], 0.5).external_metadata;
  const cases: [string, unknown, RegExp][] = [
    [
      "a ccr record with no id, next to an id on the wrapper",
      {
        id: "session_decoy_top",
        ccr: { updated_at: "2026-12-01T12:00:00Z", external_metadata: usage },
      },
      /\bid\b/,
    ],
    [
      "a ccr record with no usage, next to usage on the wrapper",
      {
        external_metadata: usage,
        ccr: { id: "session_fixture0022", updated_at: "2026-12-01T12:00:00Z" },
      },
      /external_metadata|usage/,
    ],
    ["a JSON array that holds a record", [record("session_fixture0023", [1, 2, 3, 4], 0.5)], /./],
    [
      "a ccr that is an array holding a record",
      { ccr: [record("session_fixture0024", [1, 2, 3, 4], 0.5)] },
      /./,
    ],
  ];
  for (const [name, value, field] of cases) {
    it(
      `rejects ${name} and leaves the ledger's bytes as they were`,
      () => {
        const dir = project();
        const before = ledger(dir);
        const r = spl(dir, ["ledger", "add-session", writeRecord(dir, value), "--story", "S-302"]);
        expect(r.status).not.toBe(0);
        expect(r.status).not.toBeNull();
        expect(r.stderr).toMatch(field);
        expect(ledger(dir)).toBe(before);
      },
      TIMEOUT,
    );
  }
});

describe("S-039 AC1 (strict): every UTC time in the ledger's format is accepted", () => {
  for (const time of [
    "2026-12-01T12:00:00.5Z",
    "2026-12-01T12:00:00.1234567Z",
    "2026-12-01T12:00:00.123456789Z",
  ]) {
    it(
      `records an updated_at of ${time} as ended_at`,
      () => {
        const dir = project();
        add(dir, "S-302", record("session_fixture0031", [1, 1, 1, 1], 0.1, time));
        const all = lines(dir);
        expect(all).toHaveLength(2);
        expect((all[1] as Record<string, unknown>).ended_at).toBe(time);
        expect(spl(dir, ["ledger", "check"]).status).toBe(0);
      },
      TIMEOUT,
    );
  }
});

describe("S-039 AC4 (strict): cost and the note on session records", () => {
  it(
    "shows a session record's cost of 0 as 0, not no data",
    () => {
      const dir = project();
      add(dir, "S-304", record("session_fixture0041", [1, 2, 3, 4], 0));
      const { text, md } = reports(dir);
      expect(textRows(text).get("S-304")).toEqual(["1", "10", "0.0000"]);
      expect(mdRows(md).get("S-304")).toEqual(["1", "10", "0.0000"]);
      expect(recordStories(text)).toEqual(["S-304"]);
      expect(recordStories(md)).toEqual(["S-304"]);
    },
    TIMEOUT,
  );

  it(
    "names a story whose counted lines include a session record, whatever comes after it",
    () => {
      const dir = project();
      // S-305: a record, then a SessionEnd hook line of another session (no cost).
      add(dir, "S-305", record("session_fixture0042", [10, 10, 10, 10], 0.25));
      append(dir, {
        session_id: "hook-k3",
        story: "S-305",
        reason: "other",
        ended_at: "2026-12-01T13:00:00.000Z",
        duration_s: 5,
        tokens: { input: 1, output: 1, cache_creation: 1, cache_read: 1, total: 4 },
      });
      // S-303: a record, then a run line of another session.
      add(dir, "S-303", record("session_fixture0043", [100, 100, 100, 100], 1.5));
      append(dir, {
        kind: "run",
        story: "S-303",
        session_id: "run-k4",
        at: "2026-12-01T14:00:00.000Z",
        duration_ms: 1000,
        tokens: { input: 1, output: 2, cache_creation: 3, cache_read: 4, total: 10 },
        cost_usd: 0.5,
      });
      expect(spl(dir, ["ledger", "check"]).status).toBe(0);
      const { text, md } = reports(dir);
      const want = new Map([
        ["S-303", ["2", "410", "2.0000"]],
        ["S-305", ["2", "44", "0.2500"]],
      ]);
      for (const rows of [textRows(text), mdRows(md)]) {
        for (const [id, cells] of want) expect(rows.get(id)).toEqual(cells);
      }
      expect(recordStories(text)).toEqual(["S-303", "S-305"]);
      expect(recordStories(md)).toEqual(["S-303", "S-305"]);
    },
    TIMEOUT,
  );

  it(
    "does not name a story whose counted session line has another source",
    () => {
      const dir = project();
      append(dir, {
        kind: "session",
        session_id: "manual-k5",
        story: "S-301",
        reason: null,
        ended_at: "2026-12-01T15:00:00.000Z",
        duration_s: null,
        tokens: { input: 1, output: 1, cache_creation: 1, cache_read: 1, total: 4 },
        cost_usd: 0.75,
        source: "manual-import",
      });
      add(dir, "S-303", record("session_fixture0044", [1, 1, 1, 1], 0.1));
      expect(spl(dir, ["ledger", "check"]).status).toBe(0);
      const { text, md } = reports(dir);
      expect(recordStories(text)).toEqual(["S-303"]);
      expect(recordStories(md)).toEqual(["S-303"]);
    },
    TIMEOUT,
  );
});

describe("S-039 AC5 (strict): the last record in the ledger wins", () => {
  it(
    "counts the later line in the ledger even when its updated_at is earlier",
    () => {
      const dir = project();
      add(
        dir,
        "S-304",
        record("session_fixture0051", [100, 100, 100, 100], 2, "2026-12-02T00:00:00Z"),
      );
      add(dir, "S-304", record("session_fixture0051", [1, 1, 1, 1], 0.5, "2026-12-01T00:00:00Z"));
      const { text, md } = reports(dir);
      expect(textRows(text).get("S-304")).toEqual(["1", "4", "0.5000"]);
      expect(mdRows(md).get("S-304")).toEqual(["1", "4", "0.5000"]);
    },
    TIMEOUT,
  );
});
