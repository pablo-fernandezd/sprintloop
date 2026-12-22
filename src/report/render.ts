import { RULES } from "../model/exception.js";
import type { Report, StoryRow } from "./build.js";
import type { Usage } from "./ledger.js";

export type Format = "text" | "md";

const NO_DATA = "no data";
const STORY_HEADERS = [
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
const EXCEPTION_HEADERS = ["Story", "Approved exceptions", ...RULES];
const MODEL_HEADERS = ["Story", "Model", "Tokens", "Est. cost (USD)"];
const ROLE_HEADERS = ["Story", "Role", "Tier", "Effort", "Model", "Agents", "Tokens"];
const ROLE_TITLE = "Tokens by role, tier and model";
const SECURITY_HEADERS = [
  "Severity",
  "Recorded at the review",
  "Fixed in the sprint",
  "Open now (all sprints)",
];
const SECURITY_TITLE = "Security findings";
const HUMAN_HEADERS = ["Story", "Checks", "Minutes", "Findings"];
const HUMAN_TITLE = "Human checks";
const DONE = new Set(["merged", "done"]);

const sorted = <T>(map: Map<string, T>) =>
  [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** Tokens of the counted lines, with how many had none; no data when none had tokens. */
function tokens(usage: Usage): string {
  if (usage.withTokens === 0) return NO_DATA;
  const unknown = usage.withoutTokens > 0 ? ` (+${usage.withoutTokens} without tokens)` : "";
  return `${usage.tokens}${unknown}`;
}

function storyCells(row: StoryRow): string[] {
  const u = row.usage;
  const counted = u !== undefined && u.sessions.size > 0;
  const gates = !u
    ? NO_DATA
    : sorted(u.gateFailures)
        .map(([gate, n]) => `${gate}: ${n}`)
        .join("; ") || "0";
  return [
    row.id,
    row.title,
    row.status,
    row.planned ? "planned" : "pulled in",
    counted ? String(u.sessions.size) : NO_DATA,
    counted ? tokens(u) : NO_DATA,
    u?.cost === undefined ? NO_DATA : u.cost.toFixed(4),
    gates,
    row.rounds ? String(row.rounds.reviewRounds) : NO_DATA,
    row.rounds ? String(row.rounds.rework) : NO_DATA,
  ];
}

/** Approved exceptions per story, apart from the gate failures. */
function exceptionCells(report: Report): string[][] {
  return report.rows.map((row) => {
    const counts = RULES.map((rule) => row.exceptions.get(rule) ?? 0);
    return [row.id, String(counts.reduce((a, b) => a + b, 0)), ...counts.map(String)];
  });
}

/** Security findings per severity (ADR 0012), counts only: an open one may be private. */
function securityCells(report: Report): string[][] {
  return report.security.map((r) => [
    r.severity,
    r.recorded === undefined ? NO_DATA : String(r.recorded),
    String(r.fixed),
    String(r.open),
  ]);
}

/** The human checks per story that has a `human_check` line (S-042). */
function humanCells(report: Report): string[][] {
  return report.rows.flatMap(({ id, humanChecks: h }) =>
    h ? [[id, ...[h.checks, h.minutes, h.findings].map((n) => String(n ?? NO_DATA))]] : [],
  );
}

function modelCells(report: Report): string[][] {
  return report.rows.flatMap((row) =>
    sorted(row.usage?.models ?? new Map()).map(([name, m]) => [
      row.id,
      name,
      String(m.tokens),
      m.cost.toFixed(4),
    ]),
  );
}

/** Per story, role, tier, effort and model: how many agents used it and their tokens there. */
function roleCells(report: Report): string[][] {
  return report.rows.flatMap((row) => {
    const sums = new Map<string, { agents: number; tokens: number }>();
    for (const a of row.agents) {
      const models = Object.entries(a.models);
      const split = models.length > 0 ? models : [["none", a.tokens] as const];
      for (const [model, t] of split) {
        const key = JSON.stringify([a.role ?? "none", a.tier ?? "none", a.effort ?? "none", model]);
        const sum = sums.get(key) ?? { agents: 0, tokens: 0 };
        sums.set(key, { agents: sum.agents + 1, tokens: sum.tokens + t.total });
      }
    }
    return sorted(sums).map(([key, s]) => [
      row.id,
      ...(JSON.parse(key) as string[]),
      String(s.agents),
      String(s.tokens),
    ]);
  });
}

function summary(report: Report): string {
  const planned = report.rows.filter((r) => r.planned).length;
  const done = report.rows.filter((r) => DONE.has(r.status)).length;
  return `Planned: ${planned}. Pulled in: ${report.rows.length - planned}. Done: ${done} of ${report.rows.length} (merged or done).`;
}

/** The stories whose counted lines include a session record (`spl ledger add-session`). */
function fromRecords(report: Report): string {
  const ids = report.rows.filter((r) => r.usage?.fromRecords).map((r) => r.id);
  return ids.length === 0 ? "none" : ids.join(", ");
}

/** Per story and gate, the gate failures that are manual gates run without `--confirm`. */
function unattested(report: Report): string {
  const items = report.rows.flatMap((r) =>
    sorted(r.usage?.unattested ?? new Map<string, number>()).map(([g, n]) => `${r.id} ${g} ${n}`),
  );
  return items.length === 0 ? "none" : items.join(", ");
}

function unattributed(report: Report): string {
  if (!report.sessionsRecorded) return NO_DATA;
  const u = report.unattributed;
  return u.sessions.size === 0 ? "0" : `${u.sessions.size}, tokens: ${tokens(u)}`;
}

const NOTES = [
  "no data: nothing was recorded for that story, which is not zero.",
  "Sessions, tokens and gate failures come from .sprint/ledger.jsonl; each session counts once.",
  "Est. cost is the API list price of run lines and session records (an estimate under a subscription plan).",
  "Review rounds and rework count status moves in the committed history of each story file, so a review round without a move is not seen.",
  "A manual gate not attested is one that spl move met without --confirm: nobody attested it, and no check failed.",
  "Approved exceptions (ADR 0010) are the records in this work tree's .sprint/exceptions/; they are not gate failures.",
  "Tokens by role come from the agents of each session's last session line; they are part of the sessions' tokens, not added to them.",
];

/**
 * `text` with control, format and line or paragraph separator characters (newlines, escapes,
 * bidi marks) shown as spaces. The soft hyphen and the zero-width (non-)joiners stay: words and
 * emoji sequences need them.
 */
const UNSAFE = /(?![\u00AD\u200C\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const noControls = (text: string) => Array.from(text, (c) => (UNSAFE.test(c) ? " " : c)).join("");

/** Aligns columns with two spaces; the last column is not padded. */
export function textTable(header: string[], raw: string[][]): string[] {
  const rows = raw.map((cells) => cells.map(noControls));
  const widths = header.map((h) => h.length);
  for (const r of rows)
    r.forEach((c, i) => {
      widths[i] = Math.max(widths[i] ?? 0, c.length);
    });
  return [header, ...rows].map((cells) =>
    cells
      .map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i] as number)))
      .join("  ")
      .trimEnd(),
  );
}

function renderText(report: Report): string {
  const order = [0, 2, 3, 4, 5, 6, 7, 8, 9, 1];
  const pick = (cells: string[]) => order.map((i) => (cells[i] ?? "").replace(/\s+/g, " "));
  const models = modelCells(report);
  const roles = roleCells(report);
  const human = humanCells(report);
  // Blocks joined with flat(), never spread into one call: a large ledger has many rows.
  const out: string[][] = [[`Sprint report: ${noControls(report.sprint)}`]];
  if (report.goal !== undefined) out.push([`Goal: ${noControls(report.goal)}`]);
  out.push(
    [summary(report), ""],
    textTable(
      pick(STORY_HEADERS),
      report.rows.map((r) => pick(storyCells(r))),
    ),
    [`Counts from session records (spl ledger add-session): ${fromRecords(report)}`, ""],
    textTable(EXCEPTION_HEADERS, exceptionCells(report)),
    [""],
  );
  if (report.security.length > 0)
    out.push([SECURITY_TITLE], textTable(SECURITY_HEADERS, securityCells(report)), [""]);
  if (human.length > 0) out.push([HUMAN_TITLE], textTable(HUMAN_HEADERS, human), [""]);
  if (models.length === 0) out.push(["Tokens by story and model (run lines): none"]);
  else out.push(["Tokens by story and model (run lines)"], textTable(MODEL_HEADERS, models));
  if (roles.length === 0) out.push(["", `${ROLE_TITLE} (subagents): none`]);
  else out.push(["", `${ROLE_TITLE} (subagents)`], textTable(ROLE_HEADERS, roles));
  out.push([
    "",
    `Unattributed sessions (story: null, whole ledger): ${unattributed(report)}`,
    `Manual gates not attested (counted in gate failures): ${noControls(unattested(report))}`,
    "",
  ]);
  if (report.problems.length > 0) {
    out.push(
      ["Problems"],
      report.problems.map((p) => `- ${noControls(p)}`),
      [""],
    );
  }
  out.push(NOTES);
  return `${out.flat().join("\n")}\n`;
}

/**
 * Escapes Markdown punctuation that could break a table or change the text's meaning, and `&`, so
 * that a character reference in the text is shown as written.
 */
export function escapeMd(text: string): string {
  return noControls(text.replace(/\r?\n|\r/g, " "))
    .replace(/[\\`|*_<>[\]~]/g, "\\$&")
    .replaceAll("&", "&amp;");
}

function mdTable(header: string[], rows: string[][]): string[] {
  const line = (cells: string[]) => `| ${cells.map(escapeMd).join(" | ")} |`;
  return [line(header), `| ${header.map(() => "---").join(" | ")} |`, ...rows.map(line)];
}

function renderMd(report: Report): string {
  const roles = roleCells(report);
  const human = humanCells(report);
  // Blocks joined with flat(), never spread into one call: a large ledger has many rows.
  const out: string[][] = [[`# Sprint report: ${escapeMd(report.sprint)}`, ""]];
  if (report.goal !== undefined) out.push([`Goal: ${escapeMd(report.goal)}`, ""]);
  out.push(
    [summary(report), "", "## Stories", ""],
    mdTable(STORY_HEADERS, report.rows.map(storyCells)),
  );
  out.push([
    "",
    `Counts from session records (\`spl ledger add-session\`): ${fromRecords(report)}.`,
    "",
  ]);
  out.push(["## Approved exceptions", ""], mdTable(EXCEPTION_HEADERS, exceptionCells(report)), [
    "",
  ]);
  if (report.security.length > 0)
    out.push([`## ${SECURITY_TITLE}`, ""], mdTable(SECURITY_HEADERS, securityCells(report)), [""]);
  if (human.length > 0) out.push([`## ${HUMAN_TITLE}`, ""], mdTable(HUMAN_HEADERS, human), [""]);
  out.push(["## Tokens by story and model", ""], mdTable(MODEL_HEADERS, modelCells(report)), [""]);
  out.push([`## ${ROLE_TITLE}`, ""], roles.length === 0 ? ["None."] : mdTable(ROLE_HEADERS, roles));
  out.push(["", "## Unattributed sessions", ""]);
  out.push([`Sessions with \`story: null\` in the whole ledger: ${unattributed(report)}.`, ""]);
  out.push(["## Manual gates not attested", ""]);
  out.push([`Counted in gate failures: ${escapeMd(unattested(report))}.`, ""]);
  if (report.problems.length > 0) {
    out.push(
      ["## Problems", ""],
      report.problems.map((p) => `- ${escapeMd(p)}`),
      [""],
    );
  }
  out.push(
    ["## Notes", ""],
    NOTES.map((n) => `- ${escapeMd(n)}`),
  );
  return `${out.flat().join("\n")}\n`;
}

export function renderReport(report: Report, format: Format): string {
  return format === "md" ? renderMd(report) : renderText(report);
}
