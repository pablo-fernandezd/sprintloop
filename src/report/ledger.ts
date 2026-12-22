import { DOD_GATE, NO_ORACLE_COMMAND } from "../gates/dod/check.js";
import type { Agent, LedgerLine, RunLine, SessionLine, Tokens } from "../ledger/schema.js";

/** The `source` of the session lines that `spl ledger add-session` writes. */
export const SESSION_RECORD = "session-record";

/** What the ledger says about one story, or about the sessions with no story. */
export interface Usage {
  /** Ids of the sessions counted. */
  sessions: Set<string>;
  /** Sum of the counted lines that have tokens, and how many had none. */
  tokens: number;
  withTokens: number;
  withoutTokens: number;
  /** Sum of `cost_usd` of the counted lines that have one; undefined when none was counted. */
  cost?: number;
  /** Whether a counted line is a session record (`spl ledger add-session`). */
  fromRecords: boolean;
  /** Per model name: tokens and cost, from the `models` of run lines. */
  models: Map<string, { tokens: number; cost: number }>;
  /** Failed gates per gate name. */
  gateFailures: Map<string, number>;
  /** Those of `gateFailures` that are manual gates run without `--confirm`, per gate name. */
  unattested: Map<string, number>;
}

/** The sums of a story's `human_check` lines (S-042); undefined when no line has the field. */
export type HumanChecks = Record<"checks" | "minutes" | "findings", number | undefined>;

export interface LedgerSummary {
  stories: Map<string, Usage>;
  unattributed: Usage;
  /** Whether the ledger holds any session or run line. */
  sessionsRecorded: boolean;
  /** The subagents of each story's sessions, from each session's last session line (S-025). */
  agents: Map<string, Agent[]>;
  /** Per story that has `human_check` lines. */
  humanChecks: Map<string, HumanChecks>;
}

const emptyUsage = (): Usage => ({
  sessions: new Set(),
  tokens: 0,
  withTokens: 0,
  withoutTokens: 0,
  models: new Map(),
  gateFailures: new Map(),
  unattested: new Map(),
  fromRecords: false,
});

const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

function addTokens(usage: Usage, tokens: Tokens | null): void {
  if (tokens) {
    usage.tokens += tokens.total;
    usage.withTokens++;
  } else usage.withoutTokens++;
}

/**
 * Sums the ledger per story. Each session counts once: a session with run lines counts those
 * (a run and the SessionEnd line of the same `claude -p` share the session id), otherwise its
 * last session line counts (S-014 writes the transcript's running total, and `add-session`
 * records the platform's running total, so a later record replaces an earlier one).
 */
export function summarizeLedger(lines: LedgerLine[]): LedgerSummary {
  const stories = new Map<string, Usage>();
  const unattributed = emptyUsage();
  const usageOf = (story: string | null): Usage => {
    if (story === null) return unattributed;
    const usage = stories.get(story) ?? emptyUsage();
    stories.set(story, usage);
    return usage;
  };
  const groups = new Map<string, { runs: RunLine[]; last?: SessionLine }>();
  const agents = new Map<string, Agent[]>();
  const lastSession = new Map<string, SessionLine>();
  const humanChecks = new Map<string, HumanChecks>();
  for (const line of lines) {
    // Apart from the usage: a story that has these lines alone still has no data there.
    if (line.kind === "human_check") {
      const sum = humanChecks.get(line.story);
      const add = (a?: number, b?: number) => (b === undefined ? a : (a ?? 0) + b);
      humanChecks.set(line.story, {
        checks: add(sum?.checks, line.checks),
        minutes: add(sum?.minutes, line.minutes),
        findings: add(sum?.findings, line.findings),
      });
      continue;
    }
    if (line.kind !== "gate" && line.kind !== "run") lastSession.set(line.session_id, line);
    if (line.kind === "gate") {
      const usage = usageOf(line.story);
      // A failure of `spl check dod --no-oracle` did not check the oracle (S-037 AC4).
      const skipped = line.gate === DOD_GATE && line.command === NO_ORACLE_COMMAND;
      const name = skipped ? `${line.gate} (oracle skipped)` : line.gate;
      if (!line.ok) count(usage.gateFailures, name);
      if (!line.ok && line.manual) count(usage.unattested, name);
      continue;
    }
    usageOf(line.story);
    const group = groups.get(line.session_id) ?? { runs: [] };
    groups.set(line.session_id, group);
    if (line.kind === "run") group.runs.push(line);
    else group.last = line;
  }
  for (const [id, group] of groups) {
    if (group.runs.length === 0) {
      const line = group.last as SessionLine;
      const usage = usageOf(line.story);
      usage.sessions.add(id);
      addTokens(usage, line.tokens);
      if (line.cost_usd !== undefined) usage.cost = (usage.cost ?? 0) + line.cost_usd;
      if (line.source === SESSION_RECORD) usage.fromRecords = true;
      continue;
    }
    for (const run of group.runs) {
      const usage = usageOf(run.story);
      usage.sessions.add(id);
      addTokens(usage, run.tokens);
      usage.cost = (usage.cost ?? 0) + run.cost_usd;
      for (const [name, m] of Object.entries(run.models ?? {})) {
        const sum = usage.models.get(name) ?? { tokens: 0, cost: 0 };
        usage.models.set(name, { tokens: sum.tokens + m.total, cost: sum.cost + m.cost_usd });
      }
    }
  }
  for (const line of lastSession.values()) {
    if (line.story === null || !line.agents?.length) continue;
    // Extended in place: a copy per session would be quadratic in a long ledger.
    const list = agents.get(line.story) ?? [];
    for (const agent of line.agents) list.push(agent);
    agents.set(line.story, list);
  }
  return { stories, unattributed, sessionsRecorded: groups.size > 0, agents, humanChecks };
}
