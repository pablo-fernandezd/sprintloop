// The oracle review (S-058, ADR 0014): a story starts only when the ledger holds a review of its
// acceptance tests, recorded for the story's spec commit. It reads what was recorded: who made the
// review, and what it found, is not checked here.
import { readProtectedPaths } from "../../hooks/protect-oracle/policy.js";
import { type LedgerProblem, ledgerPath, readLedger } from "../../ledger/file.js";
import type { ReviewRoundLine } from "../../ledger/schema.js";
import { type GateOutcome, registerGate } from "../../workflow/gates.js";
import { Git, oracleChanges } from "../dod/oracle.js";

/** The story's spec commit as `spl check dod` finds it, with its full hash. Throws without one. */
function specCommit(root: string, story: string): { hash: string; name: string } {
  const report = oracleChanges(root, story, readProtectedPaths(root));
  if (report.kind === "error") throw new Error(report.message);
  const [short = ""] = report.spec.split(" ", 1);
  const hash = new Git(root).run(["rev-parse", "--verify", `${short}^{commit}`]).trim();
  // A branch or a tag can have the short hash as its name, and git then takes that first.
  if (!hash.startsWith(short)) throw new Error(`${short} is also the name of a branch or a tag`);
  return { hash, name: report.spec };
}

/** Why no review counts: a ledger that cannot be read, reviews of other commits, or none. */
function reason(story: string, unread: LedgerProblem[], reviews: ReviewRoundLine[]): string {
  const [first] = unread;
  if (first) {
    const more = unread.length > 1 ? ` and ${unread.length - 1} more` : "";
    const where = first.line === 0 ? first.message : `line ${first.line}${more}`;
    return `the review rounds in .sprint/ledger.jsonl cannot be read (${where}): see spl ledger check`;
  }
  const last = reviews.at(-1)?.commit.slice(0, 7);
  if (last === undefined) return `no oracle review of ${story} is recorded`;
  return `the last oracle review recorded for ${story} is of ${last}, which is not its spec commit (a rebuilt branch has a new one: record its review again)`;
}

/**
 * Passes when the ledger holds a `review_round` line of stage `oracle` for `story` whose commit is
 * the story's spec commit. A line that could be a review round and cannot be read fails it.
 */
export function checkOracleReview(root: string, story: string): GateOutcome {
  const spec = specCommit(root, story);
  const { rounds, problems } = readLedger(ledgerPath(root));
  const unread = problems.filter((p) => p.kind === undefined || p.kind === "review_round");
  const reviews = rounds.filter((r) => r.story === story && r.stage === "oracle");
  if (unread.length === 0 && reviews.some((r) => r.commit === spec.hash)) {
    return { ok: true, details: [] };
  }
  return {
    ok: false,
    details: [
      reason(story, unread, reviews),
      `the acceptance tests of the spec commit ${spec.name} need a review before the code, by a reviewer that the writer did not start (ADR 8). Then record it:`,
      `spl ledger add-review --stage oracle --story ${story} --commit ${spec.hash} --round <n> --reviewer <role> --blocking <n> --follow-up <n>`,
    ],
  };
}

/** Registers the `oracle_review` gate, which workflow.yaml puts on the move to in_progress. */
export function registerOracleReviewGate(): void {
  registerGate("oracle_review", (context) => checkOracleReview(context.root, context.story.id));
}
