// S-043 AC3: the SARIF that CodeQL writes fails on a result whose rule has a security severity of
// 7.0 or more (GitHub's "high" and "critical").
import { CheckError, type CheckResult, filesIn, isObject, printable, readJson } from "./common.js";

const HIGH = 7.0;

/** The security severity of each rule of a run, from the driver and every extension; null: none. */
function ruleSeverities(run: Record<string, unknown>, file: string): Map<string, number | null> {
  const tool = isObject(run.tool) ? run.tool : {};
  const components = [tool.driver, ...(Array.isArray(tool.extensions) ? tool.extensions : [])];
  const out = new Map<string, number | null>();
  for (const c of components) {
    if (!isObject(c) || c.rules === undefined) continue;
    if (!Array.isArray(c.rules)) throw new CheckError(`${file}: a tool's rules are not a list.`);
    for (const r of c.rules) {
      if (!isObject(r) || typeof r.id !== "string")
        throw new CheckError(`${file}: a rule has no id.`);
      const raw = isObject(r.properties) ? r.properties["security-severity"] : undefined;
      const sev = raw === undefined ? null : Number(raw);
      if (sev !== null && !/^\d+(\.\d+)?$/.test(String(raw))) {
        throw new CheckError(`${file}: rule ${r.id} has a security severity that is not a number.`);
      }
      const old = out.get(r.id);
      out.set(r.id, old === undefined || old === null ? sev : Math.max(old, sev ?? old));
    }
  }
  return out;
}

function where(result: Record<string, unknown>): string {
  const loc = Array.isArray(result.locations) ? result.locations[0] : undefined;
  const phys = isObject(loc) && isObject(loc.physicalLocation) ? loc.physicalLocation : {};
  const uri = isObject(phys.artifactLocation) ? String(phys.artifactLocation.uri ?? "?") : "?";
  const line = isObject(phys.region) ? String(phys.region.startLine ?? "?") : "?";
  return `${uri}:${line}`;
}

/** Runs the SARIF check over every .sarif file of a folder. */
export function checkSarif(dir: string): CheckResult {
  const lines: string[] = [];
  let failures = 0;
  let results = 0;
  for (const file of filesIn(dir, ".sarif", "SARIF")) {
    const doc = readJson(file, "SARIF file");
    if (doc.version !== "2.1.0" || !Array.isArray(doc.runs) || doc.runs.length === 0) {
      throw new CheckError(`${file} is not SARIF 2.1.0 with at least one run.`);
    }
    for (const run of doc.runs) {
      if (!isObject(run) || !Array.isArray(run.results))
        throw new CheckError(`${file}: a run has no results.`);
      const rules = ruleSeverities(run, file);
      for (const r of run.results) {
        if (!isObject(r)) throw new CheckError(`${file}: a result is not an object.`);
        const id = r.ruleId ?? (isObject(r.rule) ? r.rule.id : undefined);
        const sev = typeof id === "string" ? rules.get(id) : undefined;
        if (typeof id !== "string" || sev === undefined) {
          throw new CheckError(`${file}: cannot find the rule of result ${printable(String(id))}.`);
        }
        results++;
        if (sev !== null && sev >= HIGH) {
          failures++;
          lines.push(`✗ ${printable(id)} (security severity ${sev}) at ${printable(where(r))}`);
        }
      }
    }
  }
  if (failures === 0) lines.push(`✓ No high or critical finding (${results} results).`);
  return { title: "Static analysis (CodeQL)", lines, failures };
}
