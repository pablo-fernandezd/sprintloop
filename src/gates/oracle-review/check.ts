// The oracle review (S-058, ADR 0014): a story starts only when the ledger holds a review of its
// acceptance tests, recorded for the story's spec commit. It reads what was recorded: who made the
// review, and what it found, is not checked here.
import { readProtectedPaths } from "../../hooks/protect-oracle/policy.js";
import { type LedgerProblem, ledgerPath, readLedger } from "../../ledger/file.js";
import type { ReviewRoundLine } from "../../ledger/schema.js";
import { type GateOutcome, registerGate } from "../../workflow/gates.js";
import { Git, oracleChanges } from "../dod/oracle.js";

interface SpecCommit {
  hash: string;
  /** Its short hash and its subject. */
  name: string;
}

/** The story's spec commit as `spl check dod` finds it, with its full hash. Throws without one. */
function specCommit(root: string, story: string): SpecCommit {
  const report = oracleChanges(root, story, readProtectedPaths(root));
  if (report.kind === "error") throw new Error(report.message);
  const [short = ""] = report.spec.split(" ", 1);
  // From HEAD's own history: a branch, a tag or a commit elsewhere can have a name like it.
  const history = new Git(root).run(["rev-list", "HEAD", "--"]).split("\n");
  const found = history.filter((hash) => hash.startsWith(short));
  const [hash] = found;
  if (hash === undefined || found.length > 1) {
    throw new Error(
      `${found.length} commits of this branch start with ${short}, so the gate cannot tell which one is the spec commit. Commit the same tests again on a rebuilt branch and have the review recorded for the new hash, or ask for an approved exception (ADR 10)`,
    );
  }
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
  return `the last oracle review recorded for ${story} is of ${last}, which is not its spec commit. If a rebuilt branch gave the same tests a new hash, that review is recorded again for it; if the tests changed, they need a new review`;
}

const WRITER_STOPS =
  "if you wrote this story, stop here: a reviewer that you did not start makes the review (ADR 8), and you do not record it. Whoever started that reviewer does, with:";
const AFTER_THE_FAULT =
  "if it then finds no review, a reviewer that the writer did not start makes one (ADR 8), and whoever started that reviewer records it, with:";

/**
 * The refusal: why, what is needed and from whom, and the command that records it. A `fault` is
 * what keeps the gate from looking for the review, which may be recorded already.
 */
function refuse(story: string, why: string, fault: boolean, spec?: SpecCommit): GateOutcome {
  const needed = spec
    ? `the acceptance tests need a review before the code. Their spec commit: ${spec.name}`
    : `the acceptance tests of ${story} need a spec commit that this gate can read, and then a review before the code`;
  return {
    ok: false,
    details: [
      why,
      ...(fault ? ["put that right first, then run the move again"] : []),
      needed,
      fault ? AFTER_THE_FAULT : WRITER_STOPS,
      `spl ledger add-review --stage oracle --story ${story} --commit ${spec?.hash ?? "<spec commit>"} --round <n> --reviewer <role> --blocking <n> --follow-up <n>`,
    ],
  };
}

/**
 * Passes when the ledger holds a `review_round` line of stage `oracle` for `story` whose commit is
 * the story's spec commit. A line that could be a review round and cannot be read fails it.
 */
export function checkOracleReview(root: string, story: string): GateOutcome {
  let spec: SpecCommit;
  try {
    spec = specCommit(root, story);
  } catch (err) {
    return refuse(story, (err as Error).message, true);
  }
  const { rounds, problems } = readLedger(ledgerPath(root));
  const unread = problems.filter((p) => p.kind === undefined || p.kind === "review_round");
  const reviews = rounds.filter((r) => r.story === story && r.stage === "oracle");
  if (unread.length === 0 && reviews.some((r) => r.commit === spec.hash)) {
    return { ok: true, details: [] };
  }
  return refuse(story, reason(story, unread, reviews), unread.length > 0, spec);
}

/** Registers the `oracle_review` gate, which workflow.yaml puts on the move to in_progress. */
export function registerOracleReviewGate(): void {
  registerGate("oracle_review", (context) => checkOracleReview(context.root, context.story.id));
}
