// AC2: changed lines of code between the merge base and HEAD, counted as ADR 0009 says.
import type { Git } from "../dod/oracle.js";

export interface SizeReport {
  code: number;
  excluded: number;
  /** Binary files that count toward `code`, one line each. */
  binary: string[];
}

/** Paths that ADR 0009 leaves out of the count; everything else is code. */
export function excludedFromSize(path: string): boolean {
  return (
    ["tests/", "docs/", ".sprint/"].some((dir) => path.startsWith(dir)) ||
    path === "package-lock.json" ||
    (!path.includes("/") && path.endsWith(".md"))
  );
}

/**
 * Added plus deleted lines per file, renames as a deletion plus an addition; a binary file counts
 * one line, by the base's git attributes (git 2.40 or later). Paths are relative to the git working directory of `git`'s commands.
 */
export function measure(git: Git, base: string): SizeReport {
  // Attributes come from the base, so the pull request cannot mark its own code binary.
  const fields = git.lines(
    `--attr-source=${base}`,
    "diff",
    "--numstat",
    "-z",
    "--no-renames",
    "--no-textconv",
    "--no-ext-diff",
    "--relative",
    base,
    "HEAD",
  );
  const report: SizeReport = { code: 0, excluded: 0, binary: [] };
  for (const field of fields) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(field);
    if (!match) throw new Error(`unexpected git diff --numstat output: ${field}`);
    const [, added = "", deleted = "", path = ""] = match;
    const binary = added === "-" || deleted === "-";
    const lines = binary ? 1 : Number(added) + Number(deleted);
    if (excludedFromSize(path)) report.excluded += lines;
    else {
      report.code += lines;
      if (binary) report.binary.push(path);
    }
  }
  return report;
}
