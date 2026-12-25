import type { Command } from "commander";
import type { AddHumanCheckOptions, AddReviewOptions, AddRunOptions } from "../ledger.js";

export function registerLedger(program: Command): void {
  const ledger = program.command("ledger").description("record runs in .sprint/ledger.jsonl");
  ledger
    .command("add-run")
    .description("append the tokens, cost and duration of a `claude -p --output-format json` run")
    .argument("<file>", "the run's JSON result, or - for stdin")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .option("--story <id>", "the story the run worked on (default: the one story in_progress)")
    .option("--effort <level>", "the effort level the run used, if known")
    .action(async (file: string, options: AddRunOptions) => {
      const { addRun } = await import("../ledger.js");
      process.exitCode = await addRun(file, options);
    });
  ledger
    .command("add-session")
    .description("append the tokens and cost of a cloud session from its JSON session record")
    .argument("<file>", 'the session record (or {"ccr": record}), or - for stdin')
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .option("--story <id>", "the story the session worked on (required)")
    .action(async (file: string, options: { dir: string; story?: string }) => {
      const { addSession } = await import("../ledger.js");
      process.exitCode = await addSession(file, options);
    });
  ledger
    .command("add-human-check")
    .description("append the human checks that a person did on a story's pull request")
    .requiredOption("--story <id>", "the story whose checks the person did")
    .requiredOption("--checks <n>", "how many checks the person did")
    .option("--minutes <n>", "how many minutes they took, if known")
    .option("--findings <n>", "how many problems the person found, if known")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .action(async (options: AddHumanCheckOptions) => {
      const { addHumanCheck } = await import("../ledger.js");
      process.exitCode = addHumanCheck(options);
    });
  ledger
    .command("add-review")
    .description("append one reviewer's round of review: counts only, never a finding's text")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .requiredOption("--story <id>", "the story under review")
    .requiredOption("--round <n>", "the round's number, from 1")
    .requiredOption("--reviewer <role>", "the reviewer's role, such as clean-context or security")
    .requiredOption("--commit <sha>", "the full hash of the commit reviewed")
    .requiredOption("--blocking <n>", "how many findings block")
    .requiredOption("--follow-up <n>", "how many findings are follow-ups")
    .option("--stage <stage>", "pr, or oracle for a review of the tests before the code", "pr")
    .action(async (options: AddReviewOptions) => {
      const { addReview } = await import("../ledger.js");
      process.exitCode = addReview(options);
    });
  ledger
    .command("check")
    .description("check every line of .sprint/ledger.jsonl against the published schema")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .action(async (options: { dir: string }) => {
      const { checkLedger } = await import("../ledger.js");
      process.exitCode = checkLedger(options.dir);
    });
}
