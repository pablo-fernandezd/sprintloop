import { describe, expect, it } from "vitest";
import type { LedgerLine } from "../../../src/ledger/schema.js";
import { summarizeLedger } from "../../../src/report/ledger.js";

const tokens = (total: number) => ({
  input: total,
  output: 0,
  cache_creation: 0,
  cache_read: 0,
  total,
});
const session = (id: string, story: string | null, total: number | null): LedgerLine => ({
  session_id: id,
  story,
  reason: null,
  ended_at: "2026-01-01T00:00:00.000Z",
  duration_s: null,
  tokens: total === null ? null : tokens(total),
});
const run = (id: string, story: string, total: number, cost: number): LedgerLine => ({
  kind: "run",
  story,
  session_id: id,
  at: "2026-01-01T00:00:00.000Z",
  duration_ms: 1,
  tokens: tokens(total),
  cost_usd: cost,
  models: { "model-x": { ...tokens(total), cost_usd: cost } },
});

describe("summarizeLedger", () => {
  it("counts each session once, preferring its run lines", () => {
    const s = summarizeLedger([
      session("a", "S-001", 10),
      run("a", "S-001", 12, 0.5),
      run("b", "S-001", 3, 0.25),
      session("c", "S-002", 1),
      session("c", "S-002", 4),
    ]);
    const one = s.stories.get("S-001");
    expect([...(one?.sessions ?? [])]).toEqual(["a", "b"]);
    expect(one?.tokens).toBe(15);
    expect(one?.cost).toBe(0.75);
    expect(one?.models.get("model-x")).toEqual({ tokens: 15, cost: 0.75 });
    const two = s.stories.get("S-002");
    expect(two?.tokens).toBe(4);
    expect(two?.cost).toBeUndefined();
  });

  it("adds the cost of the last session record of each session, and marks its story", () => {
    const record = (id: string, total: number, cost: number): LedgerLine => ({
      ...session(id, "S-003", total),
      kind: "session",
      cost_usd: cost,
      source: "session-record",
    });
    const s = summarizeLedger([
      record("r", 10, 1),
      session("h", "S-003", 5),
      record("r", 30, 2),
      record("q", 7, 0.5),
      record("a", 99, 9),
      run("a", "S-004", 3, 0.25),
    ]);
    const three = s.stories.get("S-003");
    expect([...(three?.sessions ?? [])].sort()).toEqual(["h", "q", "r"]);
    expect(three?.tokens).toBe(42);
    expect(three?.cost).toBe(2.5);
    expect(three?.fromRecords).toBe(true);
    const four = s.stories.get("S-004");
    expect(four?.tokens).toBe(3);
    expect(four?.cost).toBe(0.25);
    expect(four?.fromRecords).toBe(false);
    expect(summarizeLedger([session("h", "S-005", 1)]).stories.get("S-005")?.fromRecords).toBe(
      false,
    );
  });

  it("keeps sessions with no story and no tokens apart", () => {
    const s = summarizeLedger([session("a", null, 5), session("b", null, null)]);
    expect(s.unattributed.sessions.size).toBe(2);
    expect(s.unattributed.tokens).toBe(5);
    expect(s.unattributed.withoutTokens).toBe(1);
    expect(s.stories.size).toBe(0);
  });

  it("counts failed gates per gate and marks a story seen on a pass", () => {
    const gate = (g: string, ok: boolean): LedgerLine => ({
      kind: "gate",
      gate: g,
      story: "S-003",
      at: "2026-01-01T00:00:00.000Z",
      command: "spl move",
      ok,
      manual: false,
    });
    const s = summarizeLedger([gate("x", false), gate("x", false), gate("y", true)]);
    const u = s.stories.get("S-003");
    expect([...(u?.gateFailures ?? [])]).toEqual([["x", 2]]);
    expect(u?.seen).toBe(true);
    expect(u?.sessions.size).toBe(0);
  });

  it("counts a failure of spl check dod --no-oracle apart from the others (S-037)", () => {
    const gate = (command: string, ok = false, name = "dod_local"): LedgerLine => ({
      kind: "gate",
      gate: name,
      story: "S-004",
      at: "2026-01-01T00:00:00.000Z",
      command,
      ok,
      manual: false,
    });
    const s = summarizeLedger([
      gate("spl check dod --no-oracle"),
      gate("spl check dod"),
      gate("spl check dod --no-oracle"),
      gate("spl check dod --no-oracle", true),
      gate("spl move"),
      gate("spl check dod --no-oracle", false, "ci_gates"),
    ]);
    const failures = s.stories.get("S-004")?.gateFailures;
    expect(Object.fromEntries(failures ?? [])).toEqual({
      dod_local: 2,
      "dod_local (oracle skipped)": 2,
      ci_gates: 1,
    });
  });
});
