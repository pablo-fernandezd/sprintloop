// S-043 AC2: credential-shaped strings on the lines a diff adds. A finding names the file, the
// line and the kind of pattern, never the matched text.
import { CheckError, type CheckResult, printable, readText } from "./common.js";

/** Each issuer's published prefix and length. */
const PATTERNS: [string, RegExp][] = [
  ["private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}/],
  ["GitHub token", /\bgithub_pat_[A-Za-z0-9_]{82}/],
  ["npm token", /\bnpm_[A-Za-z0-9]{36}/],
  ["Slack token", /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/],
  ["AWS access key id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{32,}/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}/],
];

const HEADER =
  /^(index |(new|deleted) file mode |old mode |new mode |similarity index |dissimilarity index |rename (from|to) |copy (from|to) )/;
const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export interface Finding {
  file: string;
  line: number;
  kind: string;
}

/** The findings on the added lines of a unified diff (`git diff`), which must parse whole. */
export function scanDiff(text: string): Finding[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length === 0) throw new CheckError("The diff is empty.");
  const findings: Finding[] = [];
  let file: string | null | undefined; // undefined: no +++ line yet
  let started = false;
  let oldLeft = 0;
  let newLeft = 0;
  let lineNo = 0;
  const bad = (i: number) => new CheckError(`The diff does not parse at line ${i + 1}.`);
  lines.forEach((l, i) => {
    if (oldLeft > 0 || newLeft > 0) {
      const c = l[0];
      if (c === "\\") return;
      if ((c === " " || c === "-") && oldLeft > 0) oldLeft--;
      else if (c !== "+") throw bad(i);
      if (c === " " || c === "+") {
        if (newLeft-- <= 0) throw bad(i);
        lineNo++;
      }
      if (c === "+" && typeof file === "string") {
        for (const [kind, re] of PATTERNS) {
          if (re.test(l)) findings.push({ file, line: lineNo, kind });
        }
      }
      return;
    }
    if (l.startsWith("diff --git ")) {
      started = true;
      file = undefined;
    } else if (!started) {
      throw bad(i);
    } else if (l.startsWith("Binary files ") || l === "GIT binary patch") {
      throw new CheckError(`The diff has a binary patch at line ${i + 1}; it cannot be scanned.`);
    } else if (l.startsWith("+++ ")) {
      const path = l.slice(4);
      file = path === "/dev/null" ? null : path.replace(/\t$/, "").replace(/^("?)b\//, "$1");
    } else if (l.startsWith("@@")) {
      const m = HUNK.exec(l);
      if (!m || file === undefined) throw bad(i);
      oldLeft = Number(m[1] ?? "1");
      newLeft = Number(m[3] ?? "1");
      lineNo = Number(m[2]) - 1;
    } else if (l !== "\\ No newline at end of file" && !l.startsWith("--- ") && !HEADER.test(l)) {
      throw bad(i);
    }
  });
  if (!started) throw new CheckError("The diff does not parse: it has no file.");
  if (oldLeft > 0 || newLeft > 0) throw new CheckError("The diff ends inside a hunk.");
  return findings;
}

/** Runs the secret check over a diff file. */
export function checkSecrets(diffPath: string): CheckResult {
  const findings = scanDiff(readText(diffPath, "diff"));
  const lines = findings.map((f) => `✗ ${printable(f.file)}:${f.line}: ${f.kind}`);
  if (lines.length === 0) lines.push("✓ No credential-shaped string on an added line.");
  return { title: "Secret scan", lines, failures: findings.length };
}
