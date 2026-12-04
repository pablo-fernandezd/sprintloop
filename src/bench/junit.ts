// Reads a JUnit XML report as test ids (docs/bench/format.md, "Test ids") and their outcomes.
export type Outcome = "passed" | "failed" | "error" | "skipped" | "missing";
/** Each test id of a report, with the outcome of every test case that has it. */
export type Report = Map<string, Outcome[]>;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const TESTCASE =
  /<testcase\b((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(?:\/>|>([\s\S]*?)<\/testcase\s*>)/g;

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? whole;
    const code = name[1] === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function parseJunit(xml: string): Report {
  const report: Report = new Map();
  const text = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  for (const [, attributes = "", body = ""] of text.matchAll(TESTCASE)) {
    const values = new Map<string, string>();
    for (const [, key = "", a, b] of attributes.matchAll(ATTRIBUTE))
      values.set(key, decode(a ?? b ?? ""));
    const id = `${values.get("classname") ?? ""}::${values.get("name") ?? ""}`;
    const outcome: Outcome = /<error\b/.test(body)
      ? "error"
      : /<failure\b/.test(body)
        ? "failed"
        : /<skipped\b/.test(body)
          ? "skipped"
          : "passed";
    report.set(id, [...(report.get(id) ?? []), outcome]);
  }
  return report;
}

/** The outcome of a test id: `missing` when the report has no test case with it. */
export const outcomeOf = (report: Report, id: string): Outcome => report.get(id)?.[0] ?? "missing";

/** True when every id passed. A report without them, or with them skipped, fails. */
export const allPassed = (report: Report, ids: Iterable<string>) =>
  [...ids].every((id) => outcomeOf(report, id) === "passed");
