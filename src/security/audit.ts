// S-043 AC1: an `npm audit --json` report fails on a high or critical advisory, unless an entry of
// the allowlist names that advisory of that package with a reason, an owner and an expiry date.
import { parseDocument } from "yaml";
import { CheckError, type CheckResult, isObject, readJson, readText } from "./common.js";

export interface AllowEntry {
  package: string;
  advisory: string;
  reason: string;
  owner: string;
  expires: string;
}

const KEYS = ["package", "advisory", "reason", "owner", "expires"] as const;
const GHSA = /^GHSA(-[0-9a-z]{4}){3}$/;
const SEVERE = new Set(["high", "critical"]);
const LEVELS = new Set(["info", "low", "moderate", ...SEVERE]);

/** True for a real calendar date written YYYY-MM-DD. */
export function isDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

/** Parses the allowlist; any entry or key it does not know fails. */
export function parseAllowlist(text: string): AllowEntry[] {
  // Warnings and errors name their position only: the yaml library would quote the text.
  const parsed = parseDocument(text, { logLevel: "error" });
  const problem = [...parsed.errors, ...parsed.warnings][0];
  if (problem !== undefined) {
    const at = problem.linePos?.[0];
    throw new CheckError(`The allowlist is not valid YAML at line ${at?.line}, column ${at?.col}.`);
  }
  const doc: unknown = parsed.toJS({ maxAliasCount: 0 });
  if (!isObject(doc) || Object.keys(doc).join() !== "allow" || !Array.isArray(doc.allow)) {
    throw new CheckError("The allowlist must hold one key, allow, with a list of entries.");
  }
  const seen = new Set<string>();
  return doc.allow.map((e: unknown, i: number) => {
    const where = `Allowlist entry ${i + 1}`;
    if (!isObject(e)) throw new CheckError(`${where} is not a mapping.`);
    const extra = Object.keys(e).filter((k) => !(KEYS as readonly string[]).includes(k));
    if (extra.length > 0) throw new CheckError(`${where} has unknown keys: ${extra.join(", ")}.`);
    for (const k of KEYS) {
      const v = e[k];
      if (typeof v !== "string" || v.trim() === "") {
        throw new CheckError(`${where} needs ${k}, a non-empty string.`);
      }
    }
    const entry = e as unknown as AllowEntry;
    if (!GHSA.test(entry.advisory)) throw new CheckError(`${where}: advisory is not a GHSA id.`);
    if (!isDate(entry.expires)) throw new CheckError(`${where}: expires is not a YYYY-MM-DD date.`);
    const key = `${entry.package}\n${entry.advisory}`;
    if (seen.has(key)) throw new CheckError(`${where} repeats an earlier entry.`);
    seen.add(key);
    return entry;
  });
}

interface Advisory {
  pkg: string;
  id: string;
  severity: string;
  title: string;
}

/** The high and critical advisories of an npm audit report (format 2). */
export function severeAdvisories(report: Record<string, unknown>): Advisory[] {
  if ("error" in report) {
    const e = isObject(report.error) ? report.error : {};
    const why = [e.code, e.summary, report.message].filter((x) => x !== undefined).join(" ");
    throw new CheckError(`npm audit failed: ${why || "no reason given"}`);
  }
  const vulns = report.vulnerabilities;
  if (report.auditReportVersion !== 2 || !isObject(vulns)) {
    throw new CheckError("The audit report is not in npm audit --json's format (version 2).");
  }
  const found = new Map<string, Advisory>();
  const severe = (x: unknown) => SEVERE.has(String(isObject(x) ? x.severity : undefined));
  for (const [name, v] of Object.entries(vulns)) {
    const levels: unknown[] = [v, ...(isObject(v) && Array.isArray(v.via) ? v.via : [])];
    const odd = levels.some((x) => isObject(x) && !LEVELS.has(String(x.severity)));
    if (!isObject(v) || !Array.isArray(v.via) || odd) {
      throw new CheckError(`The audit report's entry for ${name} is not in the expected format.`);
    }
    for (const via of v.via.filter((x: unknown) => isObject(x) && severe(x))) {
      const id = /\/(GHSA-[0-9a-z-]+)$/.exec(String(via.url ?? ""))?.[1];
      const pkg = String(via.name ?? name);
      if (id === undefined || !GHSA.test(id)) {
        throw new CheckError(`A ${via.severity} advisory of ${pkg} has no GHSA id.`);
      }
      const title = String(via.title ?? "");
      found.set(`${pkg}\n${id}`, { pkg, id, severity: via.severity, title });
    }
    // A package can be vulnerable through another one: its advisory is on that one's entry.
    const traced = v.via.some((x: unknown) => severe(isObject(x) ? x : vulns[String(x)]));
    if (severe(v) && !traced) throw new CheckError(`Cannot find the advisory behind ${name}.`);
  }
  if (found.size === 0 && Object.values(vulns).some(severe)) {
    throw new CheckError("The report has high or critical packages but no such advisory.");
  }
  return [...found.values()];
}

/** Runs the audit check. */
export function checkAudit(reportPath: string, allowPath: string, today: string): CheckResult {
  if (!isDate(today)) throw new CheckError(`--today must be a YYYY-MM-DD date, not ${today}.`);
  const entries = parseAllowlist(readText(allowPath, "allowlist"));
  const advisories = severeAdvisories(readJson(reportPath, "audit report"));
  const lines: string[] = [];
  let failures = 0;
  for (const e of entries.filter((x) => x.expires < today)) {
    failures++;
    lines.push(`✗ allowlist entry for ${e.package} ${e.advisory} expired on ${e.expires}`);
  }
  for (const a of advisories) {
    const e = entries.find((x) => x.package === a.pkg && x.advisory === a.id);
    const what = `${a.pkg} ${a.id} (${a.severity}: ${a.title})`;
    if (e === undefined) {
      failures++;
      lines.push(`✗ ${what}: not in the allowlist`);
    } else if (e.expires >= today) {
      lines.push(`allowed ${what} until ${e.expires}, owner ${e.owner}: ${e.reason}`);
    }
  }
  if (lines.length === 0) lines.push("✓ No high or critical advisory.");
  return { title: "Dependency audit", lines, failures };
}
