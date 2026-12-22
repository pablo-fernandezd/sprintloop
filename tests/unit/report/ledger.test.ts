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

  it("counts failed gates per gate, and knows a story that only has a pass", () => {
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
    expect(u?.sessions.size).toBe(0);
  });

  it("counts the manual gates that failed apart, and says whether a session was recorded", () => {
    const gate = (g: string, ok: boolean, manual: boolean): LedgerLine => ({
      kind: "gate",
      gate: g,
      story: "S-003",
      at: "2026-01-01T00:00:00.000Z",
      command: "spl move",
      ok,
      manual,
    });
    const gates = [gate("x", false, true), gate("x", false, false), gate("y", true, true)];
    const s = summarizeLedger(gates);
    expect([...(s.stories.get("S-003")?.unattested ?? [])]).toEqual([["x", 1]]);
    expect([...(s.stories.get("S-003")?.gateFailures ?? [])]).toEqual([["x", 2]]);
    expect(s.sessionsRecorded).toBe(false);
    expect(summarizeLedger([...gates, session("a", "S-001", 1)]).sessionsRecorded).toBe(true);
    expect(summarizeLedger([run("a", "S-001", 1, 0)]).sessionsRecorded).toBe(true);
  });

  it("adds up the human checks per story, apart from the usage (S-042)", () => {
    const human = (story: string, checks: number, more: object = {}): LedgerLine => ({
      kind: "human_check",
      story,
      at: "2026-01-01T00:00:00.000Z",
      checks,
      ...more,
    });
    const s = summarizeLedger([
      human("S-003", 2),
      human("S-004", 1, { findings: 0 }),
      human("S-003", 3, { minutes: 10 }),
      human("S-003", 0, { minutes: 5 }),
    ]);
    expect([...s.humanChecks]).toEqual([
      ["S-003", { checks: 5, minutes: 15, findings: undefined }],
      ["S-004", { checks: 1, minutes: undefined, findings: 0 }],
    ]);
    expect(s.stories.size).toBe(0);
    expect(s.sessionsRecorded).toBe(false);
    expect(summarizeLedger([session("a", "S-001", 1)]).humanChecks.size).toBe(0);
  });

  it("keeps the agents of many sessions in order, and leaves the ledger's lines as they are", () => {
    const agent = (i: number) => ({
      id: `a${i}`,
      role: null,
      tier: null,
      effort: null,
      models: {},
      tokens: tokens(i),
    });
    const lines = Array.from(
      { length: 100_000 },
      (_, i): LedgerLine => ({ ...session(`s${i}`, "S-001", i), agents: [agent(i)] }) as LedgerLine,
    );
    const started = Date.now();
    const agents = summarizeLedger(lines).agents.get("S-001") ?? [];
    // A list copied once per session takes over 30 s here, and one extended in place under 1 s.
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(agents).toHaveLength(100_000);
    expect([agents[0]?.tokens.total, agents.at(-1)?.tokens.total]).toEqual([0, 99_999]);
    expect((lines[0] as { agents?: unknown[] }).agents).toHaveLength(1);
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
