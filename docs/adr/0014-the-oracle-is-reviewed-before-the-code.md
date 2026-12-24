# 14. The oracle is reviewed before the code

Date: 2026-12-22 · Status: proposed

## Context

ADR 6 locks a story's acceptance tests at its spec commit, and ADR 8 lets the pull request's reviewer add stricter tests when the locked ones let a wrong implementation through. That review comes after the code. When a stricter test then fails, the story goes back to its writer and needs one more round, and ADR 13 limits those rounds.

A weak oracle is the usual case here, not the exception: at 368142c, 76 of the 81 stories with acceptance tests have a `-strict` file that a reviewer wrote. A reviewer can look for many of those gaps as soon as the tests are committed, with no code to wait for.

Anthropic's "Harness design for long-running application development" (2026-03-24) has the agent that builds and the agent that judges agree on the success criteria before each sprint. Here the criteria are the story's, and the tests stand for them. The maintainer took up the idea on a card (Pablo, 2026-12-11 18:49 UTC).

## Decision

1. **A story's acceptance tests are reviewed after its spec commit and before its implementation**, while the story is `specified`. This is the oracle review.
2. **The reviewer is a clean-context session that is neither the writer's nor one the writer started**, as in ADR 8 rule 1. Its inputs are the story and its spec commit. It looks for wrong implementations that the locked tests let through, writes a stricter test for each, and gives a verdict. The plugin's `reviewer` agent has a mode for it.
3. **ADR 8's strict tests may land in this review too.** This widens ADR 8 rule 1, which allowed them only during the review of the pull request; its rules 2, 3, 4 and 6 hold as they are. Rule 5 has no part here: without an implementation, a stricter test is expected to fail. For rule 7, the story's Notes record the review, and its evidence goes on the pull request once that is open. The review of the pull request can still add strict tests of its own.
4. **The review is recorded in the ledger**, with `spl ledger add-review --stage oracle` and the full hash of the spec commit (ADR 13). Such a line does not count toward ADR 13's cap.
5. **A gate asks for the record.** `oracle_review`, on the move from `specified` to `in_progress`, passes only when the ledger holds a line of stage `oracle` for that story and its spec commit, the one that `spl check dod` finds. `--confirm` does not replace it. An approved `status_transition` exception for that move (ADR 10) lets the story go on, as for any gate.
6. **A locked test that is wrong stays a person's decision** (ADR 10). A stricter test cannot repair it, and neither the writer nor the reviewer edits it.

## How this repository does it

From the merge of S-058 on, every story that moves to `in_progress` needs this review. Stories that are `in_progress` or later by then do not.

1. The writer commits the tests alone, moves the story to `specified` in its own commit, pushes the branch and stops. Its report gives the full hash of the spec commit.
2. The orchestrator starts the oracle reviewer, as it starts the pull request's reviewers. The writer never does.
3. The orchestrator commits the strict files to the story's branch, alone, with ADR 8's exact subject. The commit message names the wrong implementations that they stop.
4. The orchestrator records the review with `spl ledger add-review --stage oracle`, adds a line about it to the story's Notes (ADR 8 rule 7), commits both on the same branch and pushes.
5. The writer pulls, runs `spl move S-NNN in_progress`, and starts the code. A move that was refused before has left a `gate` line in the writer's `.sprint/ledger.jsonl`: the writer commits it or drops it before the pull, because git does not pull over it.

## Consequences

The writer sees these strict tests before the first line of code, so a gap found here costs no round after it. In exchange, each story waits for one more review, and pays for it. The ledger holds the counts of both stages, so the two can be compared.

When a branch is rebuilt (a rebase, a cherry-pick), its spec commit gets a new hash. The recorded review then names a commit that is not the spec commit any more, the gate refuses, and its message names both. If the tests are the same (`git diff <old> <new> -- tests/acceptance tests/fixtures/locked` shows nothing of the story), whoever recorded the review records it again for the new hash. If they changed, they need a new review.

The hook of S-008 does not change either. It denies writes to the oracle while a story of the checkout is `in_progress`, and the strict files come while theirs is `specified`.

The benchmark does not change: it places its story `in_progress` directly, so the gate in the template never runs there. An oracle review is a possible condition for the study of E7 and E8, and enters it only by the maintainer's decision.

Limits:
- The gate stops a status move, not a commit. A writer who starts the code while the story is `specified` is stopped only by instructions: the `start` skill's, and here `CLAUDE.md`.
- The gate reads a record. Like the rest of the ledger it is self-reported: the gate cannot tell who made the review, or whether there was one.
- The criteria are those of the story at the spec commit, and the story's own branch can change them. The reviewer compares them with the default branch's; the gate does not.
- It does not read the counts. A review that found a wrong implementation passes, whether or not a strict test was committed for it. The review of the pull request is where that shows.
- It reads the ledger of the checkout, committed or not.
- As with `review_cap` (ADR 13), a ledger that cannot be read, a line that is not JSON or a damaged `review_round` line makes the gate fail, even next to a good record. A wrong line of another kind does not. A short hash, or one in capitals, is a damaged line.
- The gate refuses when the hash of another commit in the branch's history starts with the same seven digits as the spec commit's, because it cannot tell them apart. The other commit can come in with `main`. This is very rare. Then the same tests are committed again on a rebuilt branch, and the review is recorded for the new hash; or an approved exception (ADR 10) lets the story go on.
- It does not check that the tests are still as they were at the spec commit. `spl check dod` does, and so does the Stop hook once the story is `in_progress`.
- `spl check pr` does not ask for the record, so CI does not see that it is missing. It does ask for a label when a pull request changes the `gates` key of `workflow.yaml`, not when it changes `transitions`, which places the gate.
- `spl init` never changes a project's own `workflow.yaml`, so a project made before this gate has to add it by hand.
