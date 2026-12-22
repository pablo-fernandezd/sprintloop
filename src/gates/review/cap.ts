// The cap on review rounds (S-056, ADR 0013): one blocking finding in a round numbered
// `review.max_rounds` or later is enough, and the story does not go back to its writer until a
// person decides.
import { ledgerPath, readLedger } from "../../ledger/file.js";
import { type GateOutcome, registerGate } from "../../workflow/gates.js";
import { maxReviewRounds } from "../../workflow/review.js";

/**
 * Fails when a recorded pull request round of `story`, numbered at the cap or later, has a
 * blocking finding. A ledger line that could be such a round and cannot be read fails it too.
 */
export function checkReviewCap(root: string, story: string): GateOutcome {
  const cap = maxReviewRounds(root);
  if (cap === undefined) return { ok: true, details: [] };
  const { rounds, problems } = readLedger(ledgerPath(root));
  const unread = problems.filter((p) => p.kind === undefined || p.kind === "review_round");
  if (unread.length > 0) {
    const shown = unread.slice(0, 5).map((p) => (p.line === 0 ? p.message : `line ${p.line}`));
    const more = unread.length > 5 ? ` and ${unread.length - 5} more` : "";
    return {
      ok: false,
      details: [
        `the review rounds in .sprint/ledger.jsonl cannot be read (${shown.join(", ")}${more}): see spl ledger check`,
      ],
    };
  }
  const own = rounds.filter((r) => r.story === story && r.stage === "pr");
  if (own.length === 0) return { ok: true, details: [`no review round recorded for ${story}`] };
  const reached = own.filter((r) => r.blocking > 0 && r.round >= cap).map((r) => r.round);
  if (reached.length === 0) return { ok: true, details: [] };
  const last = reached.reduce((a, b) => Math.max(a, b));
  return {
    ok: false,
    details: [
      `review round ${last} still has a blocking finding, and the cap is ${cap} (review.max_rounds)`,
      "a person decides the next step (ADR 10): going on needs an approved status_transition exception",
    ],
  };
}

/** Registers the `review_cap` gate, which workflow.yaml puts on the rework move. */
export function registerReviewCapGate(): void {
  registerGate("review_cap", (context) => checkReviewCap(context.root, context.story.id));
}
