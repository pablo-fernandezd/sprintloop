# 8. Reviewers may strengthen a weak oracle

Date: 2026-12-02 · Status: accepted

## Context

ADR 6 locks each story's acceptance tests at the spec commit and requires an explicit, reviewed exception to change an oracle. In the first Sprint 1 stories, the clean-context reviews of S-004, S-005 and S-007 each found that the locked tests passed mutants that break an acceptance criterion: the writer's tests were green, but they did not pin the behaviour down. The first two cases were approved one by one by the maintainer. Asking every time slows the loop without adding a decision, since the remedy is always the same.

## Decision

The maintainer (Pablo, 2026-12-02) made this a standing exception to ADR 6, and a narrow one to ADR 4: the reviewer writes only the new files below and commits nothing else to the story branch.

1. During the review of the story's pull request (story `in_review`), when the clean-context reviewer of that pull request shows that the locked acceptance tests let a mutant through that breaks an acceptance criterion, the reviewer writes stricter acceptance tests. The reviewer is the one doing the pull request's `clean_context_review`, never an agent the writer started. The story's writer never writes them. [ADR 14](0014-the-oracle-is-reviewed-before-the-code.md) adds a second moment: the review of the acceptance tests before the code (story `specified`), by a reviewer that the writer did not start.
2. The stricter tests assert only what the existing acceptance criteria already require. A new or changed criterion is a change to the story, not this exception.
3. They go in a **new** file, `tests/acceptance/S-NNN.<name>-strict.test.ts` (a later strengthening of the same story uses `-strict-2`, and so on), with any new fixtures in a new folder under `tests/fixtures/locked/S-NNN/`. Existing locked files are never edited, renamed or deleted.
4. They are committed alone, after the spec commit, as `test(S-NNN): strengthen the oracle with reviewer-written acceptance tests`, and the commit message names the mutants they kill. From that commit on, the new files are locked like the rest of the oracle.
5. If the stricter tests fail on the pull request's head, the story goes back to `in_progress` and the writer fixes the code, not the tests. [ADR 13](0013-reviews-block-on-named-classes-and-have-a-cap.md) limits how many review rounds can do that before a person decides.
6. Lines in the new `-strict` file and its new fixture folder do not count toward `limits.max_pr_changed_lines`. The rest of the pull request must still fit, or needs its own approval.
7. The story's Notes record the exception with a link to this ADR, and the review verdicts and mutant evidence are posted on the pull request.

No separate exception approval is needed for these steps. The pull request still needs the usual `human_approval`.

## Consequences

A story can have more than one `test(S-NNN)` commit: the first is the spec commit, the later ones strengthen it. Tools that look for the spec commit take the first one. The human approver checks that a strengthen commit came from the pull request's reviewer, since commit metadata alone cannot tell the writer from the reviewer.

The S-008 hook needs no change: the reviewer adds the file while the story is `in_review`, when the hook does not apply, and during `in_progress` the hook still refuses every write under the oracle paths, new `-strict` files included. `spl check dod` (S-009 AC2) and the S-010 action must accept files added by a strengthen commit and, from that commit on, treat them as locked: any later change to them, or to any other locked file, is refused. S-010 AC1 must pass a strengthen commit without the `oracle-change-approved` label, and S-010 AC2 must leave the `-strict` file and its new fixture folder out of the size count (and report them separately). The texts that say the oracle is unchanged since the spec commit (`dod_local.also` and `ci_gates` in `.sprint/workflow.yaml`) read as "unchanged except for strengthen commits" and are reworded when S-009 and S-010 implement those checks.

Each strengthening is a data point for the paper: the writer's oracle was weaker than the criterion it was meant to test.
