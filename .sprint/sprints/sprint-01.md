---
id: sprint-01
dates: { start: 2026-12-07, end: 2026-12-18 }
goal: A story can be validated, moved through the workflow and protected by its locked oracle, from the CLI.
stories: [S-004, S-005, S-006, S-007, S-008, S-009]
---

## Goal

`spl validate`, `spl move`, `spl check dor`, `spl check dod` and `spl init` work on this repository, and the protect-oracle hook blocks edits to locked acceptance tests.

## Order

S-004 first (every other story reads the model), then S-005, then S-006, S-007 and S-008 in parallel (independent scopes), then S-009.

## Capacity

Six PRs for one reviewer in two weeks.

## Review

Held 2026-12-03. Goal met: `spl validate` (S-004, #30), `spl move` (S-005, #31), `spl check dor` (S-006, #35), `spl init` (S-007, #34), the protect-oracle hook (S-008, #37) and `spl check dod` (S-009, #47) are merged. The sprint was planned for 2026-12-07 to 12-18 and was built on 2026-12-02 and 03.

| Story | PR | Clean rounds | Security rounds | Mutants the locked tests killed | Strengthen commits |
| --- | --- | --- | --- | --- | --- |
| S-004 | #30 | 3 | - | 1 of 8 | b684c82 |
| S-005 | #31 | 3 | - | 4 of 9 | 1724757 |
| S-006 | #35 | 5 | - | 30 of 34 | 7ed28bd, plus the reviewer's 90-case probe corpus as a unit test (2080378) |
| S-007 | #34 | 3 | - | 0 of the 3 that broke AC2 or AC3 | 084a187 |
| S-008 | #37 | 9 | 6 | 34 of 44 (round 1) | 1a9101a, 948f9cd, 87b3726 |
| S-009 | #47 | 3 | - | 33 of 48 (round 1) | 732a87c, ffc2556, 97d0b93, 0dd25b9 |

Work pulled in from Sprint 2 once its dependencies merged: S-011 (#41, 2 rounds, 7 of 26 mutants survived, f545ccd) and S-012 (#44, 2 rounds, 4 mutants survived, c086b15). Also merged: ADR 0008 (#38), ADR 0009 with the split of S-008 into S-008 and S-019 (#40), epic E9 (#42), and the status PRs #36, #43, #45, #46 and #48.

Gates as actually applied:

| Gate | Sprint 1 reality |
| --- | --- |
| `oracle_locked` | Checked with S-009's oracle check on `main` (5292095): S-002, S-004 to S-009, S-011 and S-012 are unchanged since their spec commits except for strengthen commits. S-001 and S-003 have no acceptance tests, and the check fails closed for them. The oracle of every story merged in this sprint, S-011 and S-012 included, was strengthened by its reviewer under ADR 0008: 13 strengthen commits in 8 stories. |
| `ci_gates` | The `check` job, plus `claude plugin validate --strict` since S-011. The gate's description also names "oracle unchanged", "PR size" and "story referenced", which CI does not check until S-010. |
| `clean_context_review` | Done on every PR, by a fresh agent per PR that saw only the diff, the story and the CI output. The plugin's own reviewer agent (S-012) arrived late in the sprint and was not used. |
| `human_approval` | Delegated to Claude by Pablo (2026-12-02): merge when CI is green and the clean review has no blocking finding. Recorded in prose only, not in `workflow.yaml`. |
| Branch protection | Still not set (#33): only the owner can require `check` on `main`. |

Size: every Sprint 1 story exceeded 600 changed lines while tests counted. ADR 0009 now counts code only. S-008 still needed a split to fit, and S-009 ended at 598 lines.

## Retrospective

What worked:

1. **Clean-context review on green CI.** CI was green on every blocking round. Every blocking defect was reproduced by the reviewer with a concrete input before it was fixed.
2. **Reviewer-strengthened oracles (ADR 0008).** The writer's locked tests let mutants through in every story, S-011 and S-012 included. The norm let the reviewer close the gap without editing locked files and without asking each time. In S-008 and S-009, strict files that failed on the head gave the writer an executable target.
3. **One writer thread per story.** S-006, S-007 and S-008 were written in parallel, then S-011 and S-012. This thread only reviewed and merged. S-009 went from brief to merge in under two hours.

What did not:

1. **S-008 did not converge by analysing Bash.** It took 9 clean and 6 security rounds, 401 probes, 3 strengthenings and a split. The merged hook still lets through documented classes: a run-time `cd` followed by a relative path, symlinks the resolution does not follow, and scripts run from config. One fix-list item closed in form but not in effect. Round 4 asked that an unknown `cd` make the call non-strict, and the fix did that. P12 and P13 stay open, because a non-strict call is still checked only by the names it contains. *Proposal:* S-020, an integrity guard that checks the effect on disk with git after each tool call. It waits on Pablo's decision.
2. **Review-side suggestions caused regressions.** In seven cases, a fix that the review suggested introduced a defect that a later round caught:
   - S-006 rounds 3 and 4;
   - E9 round 2;
   - S-008 round 3 (the decoy anchor);
   - S-009 round 2, twice (the orchestrator's spec-subject rule and the reviewer's `--no-filters`);
   - the S-009 status PR (#48).
   *Adopted:* pin the reviewer's probe corpus as a regression test (S-006). The writer checks a suggested fix's side effects before applying it (shared brief). *Observation:* a suggestion should come with the probe that shows it is safe, as the reviewers' prototype fixes in S-008 and S-009 did.
3. **Reviewers wrote the fixes.** In S-008's last rounds, both reviewers wrote and verified the patch, and the writer applied it verbatim. S-009's reviewer prototyped its fixes too. It converged, but it blurs the writer and reviewer roles. *Observation:* decide whether a reviewer may hand over a patch, and record who wrote what.
4. **A writer reported a false fact.** The first S-009 PR said S-008's oracle starts in an "orphan root" commit. The writer had worked in a shallow clone, where the check silently took the boundary commit as the spec commit. The reviewer caught both the claim and the fail-open behind it. *Adopted:* writers clone with full history (shared brief), and the check fails closed in a shallow clone.

Incidents:

1. **Pushes without a green local check.** The S-006 writer pushed 561049d before running the suite, which had a duplicate probe id. The orchestrator pushed status PR #43 although `npm run check` failed, because the shared `node_modules` predated a new devDependency. CI caught both. *Adopted:* run `npm ci` after pulling. *Planned:* S-014's Stop hook runs `spl check dod`.
2. **A reviewer wiped a shared scratch folder** (`review/`), losing earlier oracle drafts and diffs, which were rebuilt. *Adopted:* each reviewer gets its own folder and works on copies.
3. **Reviewer side effects.**
   - A reviewer's fixture runs wrote vitest cache files into the shared `node_modules`.
   - The PR #44 reviewer ran one exploratory `claude -p` that reached the API.
   *Proposal:* S-013 states the reviewer's sandbox: read-only copies, no network.
4. **Usage limit.** From 00:02 to 01:50 UTC on 2026-12-03, the account's limit stopped the orchestrator, a writer thread and a reviewer at once, for 1 h 48 min. Parallel agents share one budget. *Observation:* record wall-clock time lost to limits for the paper, and consider fewer parallel security rounds.

Follow-ups:

- #33: require `check` on `main` (owner only).
- `human_approval` per risk level in `workflow.yaml`, instead of prose.
- The `ci_gates` description vs what CI checks: S-010.
- S-009's open items, in its Notes: local tampering through the graft-file target or a forged commit-graph, attribute conversions, and the untested `--timeout` bound.
- `claude plugin marketplace add/install` contacts api.anthropic.com even with nonessential traffic disabled, adding about 19 s of retries per call offline.
- S-013: align the reviewer prompt with ADR 0008 rule 1.
- ADR 0008 rule 7 does not say who writes the Notes entry. The writer did for S-012; the orchestrator did for S-008 and S-009.
- A neutral default workflow for `spl init`, instead of a copy of this repository's.

There is no token ledger yet (S-017), so cost is not reported for this sprint.
