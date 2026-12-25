import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { parseLedgerLine } from "../../../src/ledger/schema.js";

const SCHEMA = JSON.parse(
  readFileSync(join(process.cwd(), "src", "ledger", "ledger.schema.json"), "utf8"),
) as object;

function jsonSchema(): (value: unknown) => boolean {
  // ajv/dist/2020.js is CommonJS: its class is the default export or its `default` property.
  const mod = Ajv2020 as unknown as { default?: typeof Ajv2020 };
  const Ajv = mod.default ?? Ajv2020;
  const validate = new Ajv({ allowUnionTypes: true }).compile(SCHEMA);
  return (value) => validate(value) === true;
}

const TOKENS = { input: 1, output: 2, cache_creation: 3, cache_read: 4, total: 10 };
const AT = "2026-12-03T10:00:00.000Z";
const SESSION = {
  session_id: "s",
  story: "S-001",
  reason: null,
  ended_at: AT,
  duration_s: null,
  tokens: null,
};
const RUN = {
  kind: "run",
  story: "S-002",
  session_id: "r",
  at: AT,
  duration_ms: 3,
  tokens: TOKENS,
  cost_usd: 0,
};
const GATE = {
  kind: "gate",
  gate: "dod_local",
  story: "S-003",
  at: AT,
  command: "spl check dod",
  ok: false,
  manual: false,
};
const HUMAN = { kind: "human_check", story: "S-004", at: AT, checks: 2 };
const ROUND = {
  kind: "review_round",
  story: "S-004",
  round: 1,
  stage: "pr",
  reviewer: "clean-context",
  commit: "0123456789abcdef0123456789abcdef01234567",
  blocking: 0,
  follow_up: 3,
  at: AT,
};
const MODEL = { ...TOKENS, cost_usd: 1.5 };
const AGENT = {
  agent_id: "a1",
  agent_type: "sprintloop:explorer",
  role: "explorer",
  tier: "light",
  effort: "low",
  tokens: TOKENS,
  models: { "model-a": TOKENS },
};

/** Lines on which the zod schema and the published JSON Schema must agree. */
const CORPUS: unknown[] = [
  SESSION,
  { ...SESSION, kind: "session" },
  { ...SESSION, kind: null },
  { ...SESSION, story: null, tokens: TOKENS, duration_s: 0 },
  { ...SESSION, ended_at: "2026-12-03T10:00:00Z" },
  { ...SESSION, ended_at: "2026-12-03T10:00:00.123456789Z" },
  { ...SESSION, ended_at: "2026-12-03T10:00:00+01:00" },
  { ...SESSION, story: "S-01" },
  { ...SESSION, session_id: "" },
  { ...SESSION, reason: 3 },
  { ...SESSION, tokens: { ...TOKENS, total: 2 ** 53 } },
  { ...SESSION, tokens: { ...TOKENS, total: 2 ** 53 - 1 } },
  { ...SESSION, tokens: { ...TOKENS, input: 1.0 } },
  { ...SESSION, duration_s: 1.25 },
  { ...SESSION, agents: [] },
  { ...SESSION, agents: [AGENT] },
  { ...SESSION, agents: [{ ...AGENT, agent_type: null, role: null, tier: null, effort: null }] },
  { ...SESSION, agents: [{ ...AGENT, models: {} }] },
  { ...SESSION, agents: [{ ...AGENT, extra: 1 }] },
  { ...SESSION, agents: [{ ...AGENT, role: "" }] },
  { ...SESSION, agents: [{ ...AGENT, agent_id: "" }] },
  { ...SESSION, agents: [{ ...AGENT, tier: undefined }] },
  { ...SESSION, agents: [{ ...AGENT, models: { a: { input: 1 } } }] },
  { ...SESSION, agents: [{ ...AGENT, tokens: null }] },
  { ...SESSION, agents: { a1: AGENT } },
  { ...SESSION, agents: null },
  { ...SESSION, kind: "session", tokens: TOKENS, cost_usd: 0.5, source: "session-record" },
  { ...SESSION, cost_usd: 0 },
  { ...SESSION, cost_usd: -0.000001 },
  { ...SESSION, cost_usd: "1" },
  { ...SESSION, cost_usd: null },
  { ...SESSION, source: "" },
  { ...SESSION, source: 1 },
  { ...SESSION, source: null },
  RUN,
  { ...RUN, cost_usd: 0.000001 },
  { ...RUN, cost_usd: -0.000001 },
  { ...RUN, is_error: "yes" },
  { ...RUN, num_turns: -1 },
  { ...RUN, models: { a: MODEL } },
  { ...RUN, models: { a: { ...MODEL, cost_usd: undefined } } },
  { ...RUN, models: { a: { ...MODEL, extra: true } } },
  { ...RUN, models: { a: null } },
  { ...RUN, models: null },
  { ...RUN, effort: "max" },
  { ...RUN, effort: "" },
  { ...RUN, role: "writer" },
  { ...RUN, role: "reviewer" },
  { ...RUN, role: "rework" },
  { ...RUN, role: "judge" },
  { ...RUN, role: "" },
  { ...RUN, role: null },
  { ...RUN, story: "S-1234" },
  { ...RUN, session_id: 7 },
  GATE,
  { ...GATE, ok: true },
  { ...GATE, from: 1 },
  { ...GATE, from: "a", to: "b" },
  { ...GATE, command: "" },
  { ...GATE, manual: undefined },
  HUMAN,
  { ...HUMAN, checks: 0, minutes: 0, findings: 0 },
  { ...HUMAN, minutes: 15, findings: 1, by: "someone" },
  { ...HUMAN, checks: undefined },
  { ...HUMAN, checks: -1 },
  { ...HUMAN, checks: 2 ** 53 },
  { ...HUMAN, checks: "2" },
  { ...HUMAN, minutes: 1.5 },
  { ...HUMAN, minutes: null },
  { ...HUMAN, findings: -1 },
  { ...HUMAN, story: null },
  { ...HUMAN, at: undefined },
  { ...HUMAN, kind: "human_checks", checks: -1 },
  ROUND,
  { ...ROUND, stage: "oracle", round: 12, blocking: 4 },
  { ...ROUND, commit: "a".repeat(64) },
  { ...ROUND, extra: 1 },
  ...Object.keys(ROUND).map((key) => ({ ...ROUND, [key]: undefined })),
  { ...ROUND, story: null },
  { ...ROUND, round: 0 },
  { ...ROUND, round: 1.5 },
  { ...ROUND, round: "1" },
  { ...ROUND, round: 2 ** 53 },
  { ...ROUND, stage: "merge" },
  { ...ROUND, reviewer: "" },
  { ...ROUND, reviewer: "The cap is wrong" },
  { ...ROUND, reviewer: "a".repeat(41) },
  { ...ROUND, commit: "a".repeat(39) },
  { ...ROUND, commit: "A".repeat(40) },
  { ...ROUND, commit: `${"a".repeat(40)}\n` },
  { ...ROUND, blocking: -1 },
  { ...ROUND, blocking: null },
  { ...ROUND, follow_up: 0.5 },
  { ...ROUND, at: "2026-12-03" },
  { kind: "later", anything: [1, 2] },
  { kind: "" },
  { kind: false },
  {},
  [],
  "line",
  0,
  null,
].map((v) => JSON.parse(JSON.stringify(v)) as unknown);

describe("parseLedgerLine", () => {
  it("gives the same verdict as the published JSON Schema on every line of the corpus", () => {
    const valid = jsonSchema();
    for (const line of CORPUS) {
      expect(parseLedgerLine(line).ok, JSON.stringify(line)).toBe(valid(line));
    }
  });

  it("reads a line without kind as a session line", () => {
    const parsed = parseLedgerLine(SESSION);
    expect(parsed.ok && parsed.line).toEqual(SESSION);
  });

  it("returns no line for an unknown kind, and names the kind", () => {
    expect(parseLedgerLine({ kind: "later" })).toEqual({
      ok: true,
      line: undefined,
      kind: "later",
    });
  });

  it("names the kind and the field of an invalid line", () => {
    const parsed = parseLedgerLine({ ...RUN, cost_usd: -1 });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/^run line: cost_usd: /);
  });

  it("escapes control, format and line separator characters of the line's own keys", () => {
    const at = (key: string) => {
      const parsed = parseLedgerLine({ ...RUN, models: { [key]: 1 } });
      return parsed.ok ? "" : parsed.error;
    };
    expect(at("a\u001b[1m\u202eb\u2028c\u2029d\u200be")).toMatch(/models\.a\?\[1m\?b\?c\?d\?e: /);
    expect(at("::add-mask::x")).not.toContain("::add-mask");
    expect(at("model-é.1")).toContain("models.model-é.1: ");
  });
});

describe("agents' models", () => {
  it("keeps a model named __proto__ as an own key, and checks its tokens", () => {
    const models =
      '{"__proto__":{"input":1,"output":2,"cache_creation":3,"cache_read":4,"total":10}}';
    const line = JSON.parse(
      JSON.stringify({ ...SESSION, agents: [{ ...AGENT, models: {} }] }).replace(
        '"models":{}',
        `"models":${models}`,
      ),
    );
    const parsed = parseLedgerLine(line);
    expect(parsed.ok && parsed.line && "agents" in parsed.line).toBe(true);
    const agents = (parsed as { line: { agents: Array<{ models: object }> } }).line.agents;
    expect(Object.keys(agents[0]?.models ?? {})).toEqual(["__proto__"]);
    expect(({} as Record<string, unknown>).total).toBeUndefined();
    const bad = JSON.parse(JSON.stringify(line).replace('"total":10}}', '"total":-1}}'));
    expect(parseLedgerLine(bad).ok).toBe(false);
  });
});
