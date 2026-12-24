import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendLine,
  ledgerPath,
  readLedger,
  recordGateFailures,
} from "../../../src/ledger/file.js";
import type { RunLine } from "../../../src/ledger/schema.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "spl-ledger-file-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".sprint"));
  return dir;
}

const RUN: RunLine = {
  kind: "run",
  story: "S-001",
  session_id: "r",
  at: "2026-12-03T10:00:00.000Z",
  duration_ms: 1,
  tokens: { input: 1, output: 1, cache_creation: 0, cache_read: 0, total: 2 },
  cost_usd: 0,
};

describe("appendLine", () => {
  it("refuses a line that does not match the schema and writes nothing", () => {
    const file = ledgerPath(project());
    expect(() => appendLine(file, { ...RUN, cost_usd: -1 })).toThrow(/schema/);
    expect(() => readFileSync(file)).toThrow();
  });

  it("refuses a folder that is a link, also given as a relative path, and writes nothing", () => {
    const store = join(project(), ".sprint");
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-file-"));
    dirs.push(dir);
    symlinkSync(store, join(dir, ".sprint"));
    for (const file of [ledgerPath(dir), relative(process.cwd(), ledgerPath(dir))]) {
      expect(() => appendLine(file, RUN)).toThrow(/\.sprint is a link/);
    }
    expect(readdirSync(store)).toEqual([]);
  });

  it("still fails as open does when the folder is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-file-"));
    dirs.push(dir);
    expect(() => appendLine(ledgerPath(dir), RUN)).toThrow(/ENOENT/);
  });
});

describe("readLedger", () => {
  it("is empty for a missing ledger", () => {
    expect(readLedger(ledgerPath(project()))).toEqual({
      lines: [],
      rounds: [],
      problems: [],
    });
  });

  it("keeps the lines of known kinds, skips unknown kinds and numbers each problem", () => {
    const file = ledgerPath(project());
    const lines = [JSON.stringify(RUN), '{"kind":"later"}', "", "[1]", JSON.stringify(RUN)];
    writeFileSync(file, `${lines.join("\n")}\n`);
    const read = readLedger(file);
    expect(read.lines).toEqual([RUN, RUN]);
    expect(read.problems.map((p) => p.line)).toEqual([3, 4]);
  });

  it("keeps review rounds apart from the lines that hold usage", () => {
    const file = ledgerPath(project());
    const round = {
      kind: "review_round",
      story: "S-001",
      round: 2,
      stage: "pr",
      reviewer: "security",
      commit: "a".repeat(40),
      blocking: 1,
      follow_up: 0,
      at: "2026-12-03T10:00:00.000Z",
    };
    const bad = { ...round, round: 0 };
    writeFileSync(file, `${[RUN, round, bad].map((l) => JSON.stringify(l)).join("\n")}\n`);
    const read = readLedger(file);
    expect(read.lines).toEqual([RUN]);
    expect(read.rounds).toEqual([round]);
    expect(read.problems).toMatchObject([{ line: 3, kind: "review_round" }]);
  });

  it("reports a last line without its newline like any other", () => {
    const file = ledgerPath(project());
    writeFileSync(file, `${JSON.stringify(RUN)}\n{"kind":"run"`);
    expect(readLedger(file).problems).toEqual([{ line: 2, message: "not valid JSON" }]);
  });

  it("reports a symlink, even a dangling one, as not a regular file", () => {
    const dir = project();
    symlinkSync(join(dir, "nowhere"), ledgerPath(dir));
    expect(readLedger(ledgerPath(dir)).problems).toEqual([
      { line: 0, message: "not a regular file" },
    ]);
  });
});

describe("recordGateFailures", () => {
  const failure = { gate: "g", story: "S-001", command: "spl move", manual: false };

  it("writes one line per failure", () => {
    const dir = project();
    recordGateFailures(dir, [failure, { ...failure, gate: "h", from: "a", to: "b" }]);
    const { lines } = readLedger(ledgerPath(dir));
    expect(lines.map((l) => (l as { gate: string }).gate)).toEqual(["g", "h"]);
  });

  it("writes nothing and warns nothing without .sprint/", () => {
    const dir = mkdtempSync(join(tmpdir(), "spl-ledger-file-"));
    dirs.push(dir);
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    recordGateFailures(dir, [failure]);
    expect(warn).not.toHaveBeenCalled();
    expect(() => readFileSync(ledgerPath(dir))).toThrow();
  });

  it("warns once and never throws when the ledger cannot be written", () => {
    const dir = project();
    mkdirSync(ledgerPath(dir));
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => recordGateFailures(dir, [failure, failure])).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
