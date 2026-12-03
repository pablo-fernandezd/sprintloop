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

Held 2026-12-03. Goal met: `spl validate` (S-004, #30), `spl move` (S-005, #31), `spl check dor` (S-006, #35), `spl init` (S-007, #34), the protect-oracle hook (S-008, #37) and `spl check dod` (S-009, #47) are merged. The hook is not registered with Claude Code until S-014, so it protected nothing during this sprint. The sprint was planned for 2026-12-07 to 12-18 and was built on 2026-12-02 and 03.

| Story | PR | Clean rounds | Security rounds | Mutants the locked tests killed | Strengthen commits |
| --- | --- | --- | --- | --- | --- |
| S-004 | #30 | 3 | - | 1 of 8 | b684c82 (maintainer exception) |
| S-005 | #31 | 3 | - | 4 of 9 in the review log, 1 of 9 in the commit message (to be recounted) | 1724757 (maintainer exception) |
| S-006 | #35 | 5 | - | 30 of 34 | 7ed28bd |
| S-007 | #34 | 3 | - | 0 of the 3 that broke AC2 or AC3 | 084a187 |
| S-008 | #37 | 9 | 6 | 34 of 44 (round 1) | 1a9101a, 948f9cd, 87b3726 |
| S-009 | #47 | 3 | - | 33 of 48 (round 1) | 732a87c, ffc2556, 97d0b93, 0dd25b9 |

S-006 also pins the reviewer's 90-case probe corpus as a unit test (2080378). That is a test commit by the writer, not a strengthen commit.

Work pulled in from Sprint 2: S-011 (#41, 2 rounds, the locked tests killed 19 of 26 mutants, f545ccd) and S-012 (#44, 2 rounds, 4 mutants survived, c086b15). Also merged: ADR 0008 (#38), ADR 0009 with the split of S-008 into S-008 and S-019 (#40), epic E9 (#42), and the status PRs #36, #43, #45, #46 and #48.

Gates as actually applied:

| Gate | Sprint 1 reality |
| --- | --- |
| `oracle_locked` | Checked with S-009's oracle check on `main` (5292095). S-002, S-004 to S-009, S-011 and S-012 are unchanged since their spec commits, except for strengthen commits. S-001 and S-003 have no acceptance tests, so the check reports an error: no spec commit. There are 13 strengthen commits in 8 stories. 11 were made under ADR 0008. The other 2 (S-004, S-005) were earlier one-off maintainer exceptions, approved before ADR 0008 made this a standing norm. |
| `ci_gates` | The `check` job, plus `claude plugin validate --strict` since S-011. The gate's description also names "oracle unchanged", "PR size" and "story referenced". CI does not check those until S-010. |
| `clean_context_review` | Done on every PR, by a fresh agent for each PR. The reviewer never saw the PR description or the writer's reasoning. It did see more than the gate's description lists ("the diff, the story and the CI output"): a read-only copy of the repository, later with git history, and for the S-009 status PR (#48) the earlier review evidence. For #36 the review ran within about a minute of the commit: CI finished at 21:09:10 UTC and the verdict was posted at 21:09:32, so the reviewer probably did not see a finished run; the orchestrator checked CI before merging. The plugin's own reviewer agent (S-012) arrived late in the sprint and was not used. |
| `human_approval` | Pablo made these decisions himself: the S-004 and S-005 maintainer exceptions (oracle, scope and size, recorded in their Notes), the reviewer-strengthening norm (ADR 0008), the code-only size rule (ADR 0009), and the split of S-008. Merges were delegated to Claude (2026-12-02): merge when CI is green and the clean review has no blocking finding. That delegation is recorded in prose only, not in `workflow.yaml`. ADR 0008 asks the human approver to check that each strengthen commit came from the reviewer. The orchestrator did that check, and it also committed every strengthen commit (the reviewers wrote the tests). |
| Branch protection | Still not set (#33): only the owner can require `check` on `main`. |

Size: every Sprint 1 story was over 600 changed lines while tests counted. ADR 0009 now counts code only. S-008 still needed a split to fit: its code was 511 lines when the first size card went out (21:25 UTC on 2026-12-02), and review fixes took it to 694 by 21:27 and 1,102 by 21:58, when the card was re-posted with that figure before the split decision. S-009 ended at 598 lines.

## Retrospective

Roles: S-004 and S-005 were written by the orchestrator thread itself, which also ran their reviews (each by a fresh agent) and merged them. From S-006 on, each story had one writer thread other than the orchestrator (the S-006 thread later wrote S-011 as well), and the orchestrator ran the reviews (each by a fresh agent) and merged. It also wrote ADR 0008, ADR 0009, S-019, epic E9 and every status PR, and it committed the reviewers' strengthen commits. Up to #48, the orchestrator's own PRs received 22 blocking findings across 7 PRs: #30 (5, one of them size), #31 (5, one of them size), #32 (2), #38 (3), #40 (1), #42 (5) and #48 (1). One more blocker, in round 2 of the writer's PR #34, came from a Notes commit the orchestrator wrote (be4a6fa).

What worked:

1. **Clean-context review on green CI.** CI was green on every blocking round. The reviewer reproduced every blocking code defect with a concrete input before it was fixed.
2. **Reviewer-strengthened oracles.** The writer's locked tests let mutants through in every story, S-011 and S-012 included. ADR 0008 let the reviewer close the gap without editing locked files and without asking each time. In S-008 and S-009, strict files that failed on the head gave the writer a target that could be run.
3. **One writer thread per story.** S-006, S-007 and S-008 were written in parallel, then S-011 (by the S-006 thread) and S-012. S-009 went from brief to merge in about two hours.

What did not:

1. **S-008 did not converge by analysing Bash.** It took 9 clean and 6 security rounds, 401 probes, 3 strengthenings and a split. The merged hook still lets through the documented cases: a run-time `cd` followed by a relative path, symlinks the resolution does not follow, and scripts run from config. One fix did what the review asked but did not stop the attack. Round 4 asked that an unknown `cd` make the call non-strict, and the fix did that. Cases P12 and P13 (listed in S-019's Notes) still get through, because a non-strict call is still checked only by the names it contains. *Proposal:* a new story for an integrity guard that checks the effect on disk with git after each tool call. It is not in the backlog yet; it waits on Pablo's decision.
2. **Fixes the review suggested introduced defects.** A later round caught each of these. The numbers are the rounds that caught them:
   - S-006: three regressions, in rounds 2 and 4;
   - E9: one, in round 2;
   - S-008: one, in round 4 (the decoy anchor suggested in round 3);
   - S-009: two, in round 2 (the round-1 reviewer's spec-subject rule and its `--no-filters`).

   In the S-009 status PR (#48), a fix the orchestrator wrote into the Notes was also wrong; the reviewer caught it before merge.

   *Adopted:* pin the reviewer's probe corpus as a regression test. This was done for S-006; S-008's corpus is still outside the repository, and S-019's refinement will import the relevant cases. The writer briefs now tell writers to check a suggested fix's side effects before applying it. *Observation:* a suggestion should come with the probe that shows it is safe.
3. **Reviewers wrote the fixes.** In S-008's last rounds both reviewers wrote and verified the patch, and the writer applied it verbatim. S-009's reviewer wrote prototype fixes too. It converged, but it blurs the writer and reviewer roles. *Observation:* decide whether a reviewer may hand over a patch, and record who wrote what.
4. **Agents reported false facts.**
   - The S-009 PR (#47) first said that S-008's oracle starts in an "orphan root" commit. The writer had worked in a shallow clone, where the check silently took the boundary commit as the spec commit. The reviewer caught both the claim and the fail-open behind it.
   - The orchestrator's E9 PR (#42) claimed the plugin already existed, and its chat reply to the maintainer said the same; both were corrected.

   *Adopted:* writers clone with full history (writer briefs), and the check fails closed in a shallow clone.

Incidents:

1. **Pushes without a green local check.**
   - The S-006 writer pushed 561049d before running the suite, which had a duplicate probe id. The writer found the failure itself and fixed it 15 s later (26b1c4a).
   - The orchestrator pushed status PR #43 although `npm run check` failed locally, because the shared `node_modules` predated a new devDependency. The change itself was correct, and CI was green.

   No gate caught either push; CI was only the backstop. *Adopted:* run `npm ci` after pulling a change to `package-lock.json`. The writer briefs say so, and the orchestrator follows the same rule. *Proposal:* a pre-push check. S-014's Stop hook will run the Definition of Done before an agent stops, but that does not stop a push.
2. **A reviewer wiped a shared scratch folder.** During the review of #43, a reviewer deleted `review/`, losing earlier oracle drafts and diffs, which were rebuilt. *Adopted:* each reviewer gets its own folder and works on copies.
3. **Reviewers acted outside their sandbox.**
   - Reviewers' fixture runs wrote vitest cache files into the shared `node_modules`: one file on 2026-12-02 and 109 on 2026-12-03.
   - The PR #44 reviewer ran one exploratory `claude -p` that reached the API.

   *Proposal:* S-013 states the reviewer's sandbox: read-only copies, no network.
4. **Usage limit.** From 00:02 to 01:50 UTC on 2026-12-03, the account's limit stopped the orchestrator, a writer thread and a reviewer at once, for 1 h 48 min. Parallel agents share one budget. *Observation:* record wall-clock time lost to limits for the paper, and consider fewer parallel security rounds.

The writer briefs live in the project's shared files, outside the repository; they are not yet in CLAUDE.md or CONTRIBUTING.md.

Follow-ups:

- #33: require `check` on `main` (owner only).
- `human_approval` per risk level in `workflow.yaml`, instead of prose.
- S-010: make the `ci_gates` description match what CI checks, check out with `fetch-depth: 0`, let a strengthen commit pass without the `oracle-change-approved` label, and handle `paths-ignore` on `pull_request` (B13, left from #41's review).
- S-009's open items, in its Notes: local tampering through the graft-file target or a forged commit-graph, attribute conversions, and the untested `--timeout` bound.
- `claude plugin marketplace add/install` contacts api.anthropic.com even with nonessential traffic disabled, adding about 19 s of retries per call offline.
- S-013: align the reviewer prompt with ADR 0008 rule 1.
- ADR 0008 rule 7 does not say who writes the Notes entry. The writers wrote it for S-008, S-009, S-011 and S-012, and the orchestrator updated the S-008 and S-009 entries at merge. The orchestrator wrote it for S-006 and S-007.
- A neutral default workflow for `spl init`, instead of a copy of this repository's.
- Recount the S-005 mutants (the two records disagree).

There is no token ledger yet (S-017), so cost is not reported for this sprint.
