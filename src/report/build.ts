import { relative, sep } from "node:path";
import { ledgerPath, readLedger } from "../ledger/file.js";
import type { Agent } from "../ledger/schema.js";
import { loadProject } from "../model/load.js";
import { historyProblem, type Rounds, storyRounds } from "./history.js";
import { type HumanChecks, type LedgerSummary, summarizeLedger, type Usage } from "./ledger.js";
import { type SecurityRow, securityFindings } from "./security.js";
import { loadSprint } from "./sprint.js";

export interface StoryRow {
  id: string;
  title: string;
  status: string;
  planned: boolean;
  usage?: Usage;
  /** The story's agents, each once (S-025). */
  agents: Agent[];
  /** What its `human_check` lines add up to (S-042). */
  humanChecks?: HumanChecks;
  rounds?: Rounds;
  /** Approved exceptions recorded for the story, per rule (ADR 0010). */
  exceptions: Map<string, number>;
}

export interface Report {
  sprint: string;
  goal?: string;
  rows: StoryRow[];
  unattributed: Usage;
  /** Whether the ledger holds any session or run line. */
  sessionsRecorded: boolean;
  /** Security findings per severity; empty when no sprint file records a security review. */
  security: SecurityRow[];
  problems: string[];
}

const byId = (a: string, b: string) =>
  Number(a.slice(2)) - Number(b.slice(2)) || (a < b ? -1 : a > b ? 1 : 0);

/**
 * The first line of an error message, without the system call and the path that Node adds to a
 * file system error: the path can be absolute, and the problem line names the file already.
 */
export function problemText(message: string): string {
  // The path goes first: it can hold a line break of its own.
  const text = message.replace(/^(E[A-Z0-9]+: [^,]+), \w+(?: '.*')?$/s, "$1");
  return (text.split(/\r?\n/, 1)[0] ?? "").replace(/:$/, "");
}

/** Gathers the report of sprint `arg` from `.sprint/` and the git history of `root`. */
export function buildReport(root: string, arg: string): Report {
  const sprint = loadSprint(root, arg);
  const project = loadProject(root);
  const problems: string[] = [];
  const { lines, problems: ledgerProblems } = readLedger(ledgerPath(root));
  for (const p of ledgerProblems) {
    problems.push(
      `.sprint/ledger.jsonl${p.line > 0 ? `:${p.line}` : ""}: ${problemText(p.message)}`,
    );
  }
  for (const p of project.problems) {
    const file = relative(root, p.file).split(sep).join("/");
    problems.push(`${file}: ${p.field ? `${p.field}: ` : ""}${problemText(p.message)}`);
  }
  const ledger: LedgerSummary = summarizeLedger(lines);
  const listed = new Set(sprint.stories);
  const stories = project.stories.filter((s) => listed.has(s.id) || s.sprint === sprint.number);
  for (const id of [...listed].sort(byId)) {
    if (!stories.some((s) => s.id === id)) {
      problems.push(`${id}: listed in ${sprint.id} but has no valid story file`);
    }
  }
  const security = securityFindings(root, sprint.number);
  problems.push(...security.problems);
  const gitProblem = historyProblem(root);
  if (gitProblem) problems.push(gitProblem);
  const rows = stories
    .sort((a, b) => byId(a.id, b.id))
    .map((s): StoryRow => {
      const row: StoryRow = {
        id: s.id,
        title: s.title,
        status: s.status,
        planned: listed.has(s.id),
        agents: ledger.agents.get(s.id) ?? [],
        exceptions: new Map(),
      };
      for (const x of project.exceptions.filter((x) => x.story === s.id)) {
        row.exceptions.set(x.rule, (row.exceptions.get(x.rule) ?? 0) + 1);
      }
      const usage = ledger.stories.get(s.id);
      if (usage) row.usage = usage;
      const human = ledger.humanChecks.get(s.id);
      if (human) row.humanChecks = human;
      if (!gitProblem) {
        try {
          const rounds = storyRounds(root, s.id);
          if (rounds) row.rounds = rounds;
        } catch (err) {
          problems.push((err as Error).message);
        }
      }
      return row;
    });
  return {
    sprint: sprint.id,
    ...(sprint.goal === undefined ? {} : { goal: sprint.goal }),
    rows,
    unattributed: ledger.unattributed,
    sessionsRecorded: ledger.sessionsRecorded,
    security: security.rows,
    problems,
  };
}
