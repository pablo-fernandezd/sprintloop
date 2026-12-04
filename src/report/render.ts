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

function unattributed(report: Report): string {
  const u = report.unattributed;
  return u.sessions.size === 0 ? "0" : `${u.sessions.size}, tokens: ${tokens(u)}`;
}

const NOTES = [
  "no data: nothing was recorded for that story, which is not zero.",
  "Sessions, tokens and gate failures come from .sprint/ledger.jsonl; each session counts once.",
  "Est. cost is the API list price of run lines and session records (an estimate under a subscription plan).",
  "Review rounds and rework come from the committed history of each story file.",
  "Approved exceptions (ADR 0010) are the records in this work tree's .sprint/exceptions/; they are not gate failures.",
];

/** Aligns columns with two spaces; the last column is not padded. */
function textTable(header: string[], rows: string[][]): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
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
  const out = [`Sprint report: ${report.sprint}`];
  if (report.goal !== undefined) out.push(`Goal: ${report.goal}`);
  out.push(
    summary(report),
    "",
    ...textTable(
      pick(STORY_HEADERS),
      report.rows.map((r) => pick(storyCells(r))),
    ),
    `Counts from session records (spl ledger add-session): ${fromRecords(report)}`,
    "",
    ...textTable(EXCEPTION_HEADERS, exceptionCells(report)),
    "",
  );
  if (models.length === 0) out.push("Tokens by story and model (run lines): none");
  else out.push("Tokens by story and model (run lines)", ...textTable(MODEL_HEADERS, models));
  out.push("", `Unattributed sessions (story: null, whole ledger): ${unattributed(report)}`, "");
  if (report.problems.length > 0) {
    out.push("Problems", ...report.problems.map((p) => `- ${p}`), "");
  }
  out.push(...NOTES);
  return `${out.join("\n")}\n`;
}

/** Escapes Markdown punctuation that could break a table or change the text's meaning. */
export function escapeMd(text: string): string {
  return text.replace(/\r?\n|\r/g, " ").replace(/[\\`|*_<>[\]~]/g, "\\$&");
}

function mdTable(header: string[], rows: string[][]): string[] {
  const line = (cells: string[]) => `| ${cells.map(escapeMd).join(" | ")} |`;
  return [line(header), `| ${header.map(() => "---").join(" | ")} |`, ...rows.map(line)];
}

function renderMd(report: Report): string {
  const out = [`# Sprint report: ${escapeMd(report.sprint)}`, ""];
  if (report.goal !== undefined) out.push(`Goal: ${escapeMd(report.goal)}`, "");
  out.push(summary(report), "", "## Stories", "");
  out.push(...mdTable(STORY_HEADERS, report.rows.map(storyCells)), "");
  out.push(`Counts from session records (\`spl ledger add-session\`): ${fromRecords(report)}.`, "");
  out.push("## Approved exceptions", "", ...mdTable(EXCEPTION_HEADERS, exceptionCells(report)), "");
  out.push("## Tokens by story and model", "", ...mdTable(MODEL_HEADERS, modelCells(report)), "");
  out.push("## Unattributed sessions", "");
  out.push(`Sessions with \`story: null\` in the whole ledger: ${unattributed(report)}.`, "");
  if (report.problems.length > 0) {
    out.push("## Problems", "", ...report.problems.map((p) => `- ${escapeMd(p)}`), "");
  }
  out.push("## Notes", "", ...NOTES.map((n) => `- ${escapeMd(n)}`));
  return `${out.join("\n")}\n`;
}

export function renderReport(report: Report, format: Format): string {
  return format === "md" ? renderMd(report) : renderText(report);
}
