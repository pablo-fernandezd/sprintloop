import type { Command } from "commander";
import { checkAudit } from "../security/audit.js";
import { CheckError, type CheckResult, printable, writeSummary } from "../security/common.js";
import { checkDeps } from "../security/deps.js";
import { checkSarif } from "../security/sarif.js";
import { checkSecrets } from "../security/secrets.js";

/** Runs one check: 0 when it passes, 1 when it fails or cannot read its input (fail closed). */
export function runCheck(summary: string | undefined, check: () => CheckResult): number {
  let result: CheckResult;
  try {
    result = check();
  } catch (e) {
    const message = e instanceof CheckError ? e.message : `unexpected error: ${String(e)}`;
    console.error(`✗ ${printable(message)}`);
    result = { title: "Security check", lines: [`✗ ${message}`], failures: 1 };
    writeSummary(summary, result);
    return 1;
  }
  for (const line of result.lines) console.log(printable(line));
  writeSummary(summary, result);
  return result.failures > 0 ? 1 : 0;
}

export function registerSecurity(program: Command): void {
  const security = program.command("security").description("pull request security checks (ADR 12)");
  const summary = [
    "--summary <file>",
    "append the result to this Markdown file (job summary)",
  ] as const;
  security
    .command("audit")
    .description("fail on high or critical npm audit advisories not in the allowlist")
    .requiredOption("--report <file>", "output of npm audit --json")
    .requiredOption("--allowlist <file>", "allowlist, as docs/security/audit-allowlist.yaml")
    .option("--today <date>", "judge expiry on this YYYY-MM-DD date (default: today, UTC)")
    .option(...summary)
    .action((o: { report: string; allowlist: string; today?: string; summary?: string }) => {
      const today = o.today ?? new Date().toISOString().slice(0, 10);
      process.exitCode = runCheck(o.summary, () => checkAudit(o.report, o.allowlist, today));
    });
  security
    .command("secrets")
    .description("fail on credential-shaped strings in the lines a diff adds")
    .requiredOption("--diff <file>", "unified diff (git diff --text)")
    .option(...summary)
    .action((o: { diff: string; summary?: string }) => {
      process.exitCode = runCheck(o.summary, () => checkSecrets(o.diff));
    });
  security
    .command("deps")
    .description("list the runtime dependencies that the head adds, removes or changes")
    .requiredOption("--base <dir>", "folder with the base's package.json and package-lock.json")
    .requiredOption("--head <dir>", "folder with the head's package.json and package-lock.json")
    .option(...summary)
    .action((o: { base: string; head: string; summary?: string }) => {
      process.exitCode = runCheck(o.summary, () => checkDeps(o.base, o.head));
    });
  security
    .command("sarif")
    .description("fail on static analysis findings of security severity 7.0 or more")
    .requiredOption("--sarif <dir>", "folder with the .sarif files")
    .option(...summary)
    .action((o: { sarif: string; summary?: string }) => {
      process.exitCode = runCheck(o.summary, () => checkSarif(o.sarif));
    });
}
