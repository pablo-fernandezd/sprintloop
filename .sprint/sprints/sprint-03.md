---
id: sprint-03
dates: { start: 2027-01-11, end: 2027-01-22 }
goal: GitHub sync, ledger and sprint report; release v0.1.0.
stories: [S-015, S-016, S-017, S-018, S-022]
---

## Release gate (dogfooding)

v0.1.0 ships only if this repository's own Sprint 3 was run with Sprintloop and `spl report sprint-03` shows tokens, gate failures and rework per story.

## Also in this sprint

Refine E7 (evaluation harness) so that Sprint 4 starts with ready stories.

## Review

Held 2026-12-03. The sprint was planned for 2027-01-11 to 2027-01-22 and was built on 2026-12-03, the same day as Sprint 2's review.

The goal was met in code, but the release gate was not met:
- GitHub sync: `spl sync push` (S-015, #57, merged in Sprint 2) and `spl sync pull` (S-016, #69). Neither has run against this repository: these sessions hold only a placeholder token, and `spl` refuses it before any request (#74).
- The ledger: S-017, #75. It has run lines from `claude -p` results, gate lines from failed gates, and a published schema.
- The sprint report: S-018, #79. `spl report sprint-03` runs on `main`.
- Trusted PR gates, from Sprint 2's security review: S-022, #70. Since #77, `spl-gates` builds `spl` from the base, runs the locked tests from that trusted build, and names any change to the judging job.

**Release gate.** It is not met by data. `spl report sprint-03` on `main` shows 5 of 5 stories done, review rounds and rework for every story, and gate failures for S-017 and S-018. Sessions, tokens and cost are "no data" for all five. Gate failures are "no data" for the other three. The cause is that these cloud sessions do not run the plugin, so no SessionEnd hook wrote a line. The three gate lines in the ledger came from `spl move`. Only S-017's records a gate that ran and failed. S-018's two are manual gates, recorded because `spl move` ran without `--confirm` (#81). Whether v0.1.0 ships under an ADR 0010 exception, or waits for real token data, was the maintainer's decision. On 2026-12-04 Pablo chose "Esperar a tokens reales" on the card. v0.1.0 is not published until `spl report sprint-03` shows tokens, gate failures and rework per story, as the release gate above says. S-039 (Sprint 4) records the writer threads' tokens; see sprint-04.md.

**Release.** On 2026-12-04, after #113 recorded each writer thread's usage from the platform's session records with S-039's `spl ledger add-session` (#107), `spl report sprint-03` on `main` showed sessions, tokens, gate failures and rework for all five stories: about 143 million tokens, 98% of them cache reads, and about 57 USD at API list prices. These are the writer threads only; the reviewers and the orchestrator are not counted (S-039's Notes). One gap remains. S-015, S-016 and S-022 show 0 gate failures because they were built with an `spl` that did not yet write failed gates to the ledger (S-017, #75). Read those three zeros as "not recorded", not as "no gate failed". With that note, Pablo chose "Publicar v0.1.0" on the card. #123 set the version to 0.1.0 on `main` (6a91f4b). These sessions cannot create a GitHub release or push a tag, so the maintainer tags it and publishes the release, not on npm. Until then v0.1.0 is not published.

| Story | PR | Risk | Clean rounds | Security rounds | Mutants (round 1) | Strengthen commits on `main` | Code lines |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S-016 | #69 | low | 3 (round 1 blocked) | - | 36; the locked tests killed 19 | 52cefc9, 8ca4dcb | 267 |
| S-017 | #75 | low | 3 (round 1 blocked) | - | 75; the locked tests killed 54 | 3d4a126, e301e54 (with the label) | 587 |
| S-018 | #79 | low | 2 | - | 50; 16 survived the locked tests, and 14 of those break a criterion | cec61be | 463 |
| S-022 | #70 | medium | 6 (rounds 1 and 2 blocked) | 6 (rounds 1 to 4 blocked) | 60; the locked tests killed 51 | 3e17886, fc1b926 | 600 |

Code lines are counted under ADR 0009 at the merge. Each one is within the limit of 600, and S-022 reached it exactly.

Approved exceptions (ADR 0010): five, which Pablo decided on four cards:
- S-014's status reached `merged` by hand (#66).
- S-014's locked transcript lost a model identifier (#76, 879c3f0).
- S-017's spec was rewritten before it was pushed.
- One card covered two S-017 exceptions: the label `oracle-change-approved` for e301e54, whose subject was wrong, and the redaction commit 4f1ab90.

`spl check dod` cannot accept an approved oracle change yet. So it fails on `main` for S-014 and S-017, on their approved exceptions. S-023 (#64) gives them a path.

Also merged:
- ADR 0010 and the backlog for S-023, S-024, S-025 and epic E10 (#73);
- the status PRs #72, #77, #78 and #80;
- the E7 refinement (#82), described below.

**E7 refinement.** E7 was split into S-026 to S-038 (#82). A clean reviewer checked the design over five rounds, by running today's `spl` and git on workspaces built as the stories describe. It found 11, 5, 3 and 1 blockers in rounds 1 to 4, and none in round 5. They include:
- a `full` workspace that the current `spl` could not run;
- leaks of the holdout and of upstream history;
- a "resolved" that could be gamed;
- prompts and permissions that differed by condition;
- host steps that ran the agent's code;
- benchmarks that a correct solution could not pass.

Its last two non-blocking points are fixed in this PR (S-028, S-033).

Gates as actually applied:

| Gate | Sprint 3 reality |
| --- | --- |
| `ci_gates` | From #77 on, `spl-gates` judges with `spl` built from the base. The head's install, build and tests still run in the same job, which S-022's Notes list as known limits. The workflow still comes from the merge ref, so a pull request can change it, and S-022's AC4 names such a change. #58 holds what S-022's reviews left, and S-024 plans a judging job that runs no code of the head. |
| `oracle_locked`, `dod_local` | Every story's acceptance tests were committed alone before the code. Each story also got reviewer strict tests, 7 strengthen commits in all. One commit, e301e54, had the wrong subject and needed the label. |
| `clean_context_review` | Done on every PR, including the status PRs, #73 and #82. Each story PR had its own fresh agent, resumed for later rounds. |
| `risk.medium.extra` (security review) | S-022, the only medium story built in this sprint, had six security rounds before the merge. S-015, also medium, merged in Sprint 2 with its own. |
| `human_approval` | Merges were delegated to Claude. Pablo decided five exceptions on four cards. Still open with him at the review: the v0.1.0 release, where the pilot benchmark's data lives, and S-020. He decided the first two on 2026-12-04 (see sprint-04.md), and later that day chose to publish v0.1.0 (see Release above). |

## Retrospective

Roles: one writer thread per story (S-016, S-017, S-018 and S-022). The orchestrator thread ran the reviews, merged, committed the strengthen and exception commits, and wrote the status, backlog and refinement PRs.

Its own PRs this sprint received 25 blocking findings across 8 PRs:
- #82, the E7 refinement: 20 design defects in the stories, many of them shown by running code;
- #73: 2, both from the reviewer's own round 1 wording;
- #76: 2 wrong sentences;
- #77: 1 overclaim;
- #66 (S-014's status, from Sprint 2), #72, #78 and #80: none in this sprint. #66's round 1 blockers are counted in Sprint 2's review.

What worked:

1. **A security review that probes.** S-022's security review found two blockers that no clean round had found, each shown with a probe. A symlink committed in the head put the base inside the head's tree, so the head's `node` replaced the judge and every gate passed. An empty folder, left when the base's config was loaded, would have failed every later PR at the digest check.
2. **Strict tests, again.** Every story needed them, 7 strengthen commits in all. S-018's brief listed the mutants to think about, and its locked tests still let 14 criterion-breaking mutants through.
3. **Refinement that runs code.** E7's 20 blockers were found before any line of code, by a reviewer who, among other checks, built the workspaces the stories describe. Each would have cost a story PR, or a pilot run, later.
4. **Report on its own sprint.** `spl report sprint-03` counted review rounds and rework from the history of each story file, with no ledger. It says "no data" where nothing was recorded, which is why the release gate could not be passed by an empty ledger.

What did not:

1. **No token data from dogfooding.** These sessions do not run the plugin, so the ledger has no session lines. That blocks the release gate as written. *Proposal:* enable the plugin in the writer sessions, so that each PR commits its own session lines to the ledger (its `merge=union` attribute allows that). Until then, the paper's cost numbers come from E7's runs, not from this repository. *Superseded on 2026-12-04:* the plugin does not run in these Project threads, so S-039 records each writer thread's usage from the platform's session record (sprint-04.md).
2. **Model identifiers in locked files.** The locked fixtures of two stories held a recorded model identifier: S-014's transcript and S-017's two run results. One PR body held a model family name. Each story's fixtures needed an approved oracle exception. S-018's brief asked for placeholder model names in fixtures, and S-018 needed none. *Adopted:* the shared brief (`common-loop.md`) now asks for them, so every later story's brief does.
3. **A strengthen commit with the wrong subject.** e301e54 carried " (round 2)", so the oracle gate took it as an unapproved oracle change, and the branch could not be rewritten. *Adopted:* the exact ADR 0008 subject, with the round in the body.
4. **A merge while CI was running.** #72 merged while a second run on the same head, started by a body edit, was still running. *Adopted:* `mergeable_state` must be `clean` before the merge.
5. **A relayed approval is not an approval.** The S-017 writer's environment refused the redaction commit, because Pablo's approval reached it from another thread. The orchestrator, who held the card, committed it (4f1ab90). *Adopted:* a commit that needs Pablo's approval is made in the thread where he gave it.
6. **S-022 hit the size limit.** It took six rounds of each review and merged at exactly 600 code lines. Its reviews' leftovers went to #58: five hardening items, one of them outside S-022's scope, and the surviving mutants. *Proposal:* S-024 moves the judge into a job that runs no head code, instead of hardening one job further.

Incidents (details in the review log):

1. **Usage limit.** The account's limit stopped S-022's writer until about 16:50 UTC.
2. **A test timeout in CI.** On S-022's branch, `spl-gates` failed at 07b9457 on a 5 s timeout in an S-010 test. 5e3f591 gave the locked tests a 60 s timeout, and `spl-gates` passed again at 4fdf077.
3. **A stray file.** `action/locked-tests.sh.copy`, left by a discarded unit test, was committed in 63c8f9a on S-022's branch. It was gone at the head before the merge.

Follow-ups:

- #81: `spl report` says "Unattributed: 0" with no data, and eight smaller points.
- #74: run `spl sync` against this repository from a machine with a real token.
- #58 and #62: hardening left from S-022 and S-015.
- #64: approved oracle exceptions in `spl check dod`, now S-023.
- #56, #71, #54 and #33 are unchanged.
- S-019 is still held for S-020.
