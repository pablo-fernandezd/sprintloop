// Reads a JUnit XML report as test ids (docs/bench/format.md, "Test ids") and their outcomes.
export type Outcome = "passed" | "failed" | "error" | "skipped" | "missing";
/** Each test id of a report, with the outcome of every test case that has it. */
export type Report = Map<string, Outcome[]>;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const OPEN = /<testcase\b((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? whole;
    const code = name[1] === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Reads every `<testcase>` in one pass, so a report with unclosed elements stays linear. */
export function parseJunit(xml: string): Report {
  const report: Report = new Map();
  const text = xml.replace(/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, "");
  for (let at = text.indexOf("<testcase"); at !== -1; at = text.indexOf("<testcase", at + 1)) {
    OPEN.lastIndex = at;
    const open = OPEN.exec(text);
    if (!open) continue;
    const next = text.indexOf("<testcase", at + 1);
    const rest = text.slice(OPEN.lastIndex, next === -1 ? text.length : next);
    const body = open[2]
      ? ""
      : rest.slice(0, (rest.indexOf("</testcase") + 1 || rest.length + 1) - 1);
    const values = new Map<string, string>();
    for (const [, key = "", a, b] of (open[1] ?? "").matchAll(ATTRIBUTE))
      values.set(key, decode(a ?? b ?? ""));
    const id = `${values.get("classname") ?? ""}::${values.get("name") ?? ""}`;
    const child = /<(error|failure|skipped)\b/.exec(body)?.[1];
    const outcome: Outcome = child === "failure" ? "failed" : ((child as Outcome) ?? "passed");
    report.get(id)?.push(outcome) ?? report.set(id, [outcome]);
  }
  return report;
}

/** The outcome of a test id: `missing` without a test case, else its first one that did not pass. */
export const outcomeOf = (report: Report, id: string): Outcome =>
  report.get(id)?.find((o) => o !== "passed") ?? (report.has(id) ? "passed" : "missing");

/** True when every id passed. A report without them, or with them skipped, fails. */
export const allPassed = (report: Report, ids: Iterable<string>) =>
  [...ids].every((id) => outcomeOf(report, id) === "passed");
