import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MAX_BYTES, sprintFiles } from "../gates/sprint/file.js";
import {
  BLOCK,
  parseSecurityReview,
  SEVERITIES,
  type SecurityReview,
  type Severity,
} from "../gates/sprint/review.js";

/** The findings of one severity, counted for one sprint's report (S-044). */
export interface SecurityRow {
  severity: Severity;
  /** Recorded at the sprint's own review; absent when its file has no block that can be read. */
  recorded?: number;
  /** Fixed in the sprint, whichever review found them. */
  fixed: number;
  /** Open today, whichever review found them. */
  open: number;
}

/**
 * Counts the findings in every sprint file's `security_review` block. `rows` is empty when no
 * sprint file has one that can be read. A file that cannot be read or judged is named in `problems`.
 */
export function securityFindings(
  root: string,
  sprint: number,
): { rows: SecurityRow[]; problems: string[] } {
  const folder = join(root, ".sprint", "sprints");
  const problems: string[] = [];
  const reviews: SecurityReview[] = [];
  let own: SecurityReview | undefined;
  for (const { name, number } of sprintFiles(folder)) {
    try {
      const st = statSync(join(folder, name));
      if (!st.isFile()) throw new Error("must be a regular file");
      if (st.size > MAX_BYTES) throw new Error("is over 1 MB");
      const source = readFileSync(join(folder, name), "utf8");
      if (!source.includes(BLOCK)) continue; // no block, whatever else is wrong with the file
      const review = parseSecurityReview(source, number);
      if (!review) continue;
      reviews.push(review);
      if (number === sprint) own = review;
    } catch (err) {
      problems.push(`.sprint/sprints/${name}: ${BLOCK}: ${(err as Error).message}`);
    }
  }
  if (reviews.length === 0) return { rows: [], problems };
  const all = reviews.flatMap((r) => r.findings);
  const rows = SEVERITIES.map((severity): SecurityRow => {
    const of = all.filter((f) => f.severity === severity);
    return {
      severity,
      ...(own ? { recorded: own.findings.filter((f) => f.severity === severity).length } : {}),
      fixed: of.filter((f) => f.fixed?.sprint === sprint).length,
      open: of.filter((f) => !f.fixed).length,
    };
  });
  return { rows, problems };
}
