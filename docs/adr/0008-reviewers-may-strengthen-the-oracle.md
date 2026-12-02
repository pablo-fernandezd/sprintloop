# 8. Reviewers may strengthen a weak oracle

Date: 2026-12-02 · Status: accepted

## Context

ADR 6 locks each story's acceptance tests at the spec commit and requires an explicit, reviewed exception to change an oracle. In Sprint 1 the clean-context reviews of S-004, S-005 and S-007 each found that the locked tests passed mutants that break an acceptance criterion: the writer's tests were green, but they did not pin the behaviour down. The first two cases were approved one by one by the maintainer. Asking every time slows the loop without adding a decision, since the remedy is always the same.

## Decision

The maintainer (Pablo, 2026-12-02) made this a standing exception to ADR 6:

1. When a clean-context reviewer shows that the locked acceptance tests let a mutant through that breaks an acceptance criterion, the reviewer writes stricter acceptance tests. The writer of the story never does.
2. They go in a **new** file, `tests/acceptance/S-NNN.<name>-strict.test.ts`, with any new fixtures in a new folder under `tests/fixtures/locked/S-NNN/`. Existing locked files are never edited.
3. They are committed alone, after the spec commit, as `test(S-NNN): strengthen the oracle with reviewer-written acceptance tests`, and the commit message names the mutants they kill.
4. The changed lines they add to the pull request may take it over `limits.max_pr_changed_lines`. That overage is accepted as part of this exception; any other overage still needs its own approval.
5. The story's Notes record the exception with a link to this ADR, and the review evidence is kept with the pull request.

No per-pull-request approval is needed for these steps.

## Consequences

A story can have more than one `test(S-NNN)` commit: the first is the spec commit, the later ones strengthen it. Tools that look for the spec commit take the first one. The oracle checks (the S-008 hook, `spl check dod` in S-009 and the S-010 action) must recognise such a commit: a new `-strict` file added in a `test(S-NNN): strengthen the oracle` commit is allowed, while an edit to an existing locked file is still refused. Each strengthening is a data point for the paper: the writer's oracle was weaker than the criterion it was meant to test.
