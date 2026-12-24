---
name: verify
description: Check the local Definition of Done for one Sprintloop story and move it to verified. Use when its implementation is finished and before opening the pull request.
argument-hint: S-NNN
disable-model-invocation: true
---

Verify story $0 against the local Definition of Done.

## Steps

1. Read `.sprint/stories/$0.md`. The story must be `in_progress` and you must be on its branch.
2. Check that every acceptance criterion has at least one test under `tests/acceptance/$0.*`.
3. Run `spl move $0 verified`. It runs `spl check dod $0`: `npm run check` and the check that the locked tests are unchanged since the spec commit (reviewer `-strict` files excepted, ADR 0008).
4. Commit the status change alone with the trailer `Story: $0`.

What this covers: `spl check dod` and `spl move` judge the checkout they run in and only this story's locked files. The Stop hook also judges the project at the session's `cwd` (a git worktree included) and blocks on any other locked file the branch changed since the default branch (another story's test, a shared fixture), unless a strengthen commit or an approved exception covers it. CI's `spl check pr` checks every protected path.

`spl` is the Sprintloop CLI and must be on PATH; if it is not, stop and say so.

After each review round of the pull request, record each reviewer's counts from its report with `spl ledger add-review --story $0 --round <n> --reviewer <role> --commit <sha> --blocking <n> --follow-up <n>`, and commit the ledger on the story's branch. The cap below counts only these lines.

After a review with a blocking finding, the story goes back with `spl move $0 in_progress`. When that move refuses because the story reached `review.max_rounds` (the gate `review_cap`), stop: do no more rework and do not change the status, the ledger or `workflow.yaml`. A person decides the next step. If they decide to go on, that is recorded as an approved exception (ADR 10, rule `status_transition`, `in_review` to `in_progress`) on the default branch. Merge the default branch into the story's branch, and then the move passes.

## Stop when

- `spl move $0 verified` fails: show its output. Fix the code, never the locked tests, then run it again.
- A criterion has no test: report it and stop. The writer does not add tests after the spec commit.
- The story is `verified`: hand over to `/sprintloop:pr $0`.

## Output

```
Story: $0
Definition of Done: pass | fail
Failing: <gate or test> (or "none")
Status: verified | in_progress
Next: /sprintloop:pr $0 | <what to fix>
```
