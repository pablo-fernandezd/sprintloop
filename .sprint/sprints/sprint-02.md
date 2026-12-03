---
id: sprint-02
dates: { start: 2026-12-21, end: 2027-01-08 }
goal: Sprintloop installs as a Claude Code plugin; its hooks enforce the oracle and DoD locally, its skills run the ceremonies (DoR included), and CI applies the PR gates.
stories: [S-010, S-011, S-012, S-013, S-014, S-019, S-021]
---

## Notes

Holiday period: capacity is lower. S-011 can start as soon as S-002 is merged.

S-020 is reserved for the oracle integrity guard that the orchestrator proposed after S-008 (after each tool call, it checks the effect on the locked files on disk with git); it waits on the maintainer's decision and has no story file yet. S-021 was added on 2026-12-03 from the security review of S-010.

## Review

Held 2026-12-03. The sprint was planned for 2026-12-21 to 2027-01-08 and was built on 2026-12-03.

Goal met in code, with limits:
- The plugin installs: S-011 and S-012, both merged in Sprint 1.
- Its hooks run the oracle and Definition of Done checks locally: S-014, #52. S-014's own Notes say what that means: the hooks guard against mistakes, and the enforcement is CI. These sessions did not run the plugin, so the hooks protected nothing during this sprint.
- Its skills run the ceremonies, DoR included: S-013, #51.
- CI applies the PR gates: S-010, #50, hardened by S-021, #63.

Not done:
- S-019, the Bash cases left over from S-008. It is held until Pablo decides on S-020, the oracle integrity guard.
- S-014's story file still says `in_progress` on `main`. `spl move` cannot pass `verified`, because `spl check dod` cannot accept an oracle change that the maintainer approved. It can reach `merged` in two ways: a maintainer exception (#66), or a fix for #64 and then `spl move`. Meanwhile, with the plugin enabled, its hooks deny other stories' spec writes while S-014 is `in_progress`.

| Story | PR | Clean rounds | Security rounds | Mutants (round 1) | Strengthen commits on `main` |
| --- | --- | --- | --- | --- | --- |
| S-010 | #50 | 3 (round 1 blocked) | 1, after the merge (missed, #56): 2 blockers | 58; the locked tests killed 40 | 13d8a50, 85f7a61 |
| S-013 | #51 | 3 (round 1 blocked) | - (risk low) | 37; the locked tests missed 10 that break an AC | aecfc87, b6d7587 |
| S-014 | #52 | 4 (round 1 blocked) | 2, no blocker | 52 run against the locked tests, which killed 39 | a61aea5, e04530e |
| S-021 | #63 | 2 (round 1 blocked) | 3: 1 blocker in the first | 53; the locked tests killed 36 | 33181cb, 8075eae |

S-014's two strengthen commits were first made as 7e80a9f and 1c94075. They were made again after the branch was rewritten.

Pulled in from Sprint 3: S-015, #57.
- It had 3 clean rounds (rounds 1 and 2 blocked) and 3 security rounds, with 1 blocker in the first.
- The locked tests killed 43 of 58 mutants.
- Strengthen commits: d12cbc4, fe4ca59, 0f88c25.
- It reached 600 code lines, the limit, at 3d62a03 and merged at 599. The streamed byte cap and the overall deadline went to #62 because of the limit, and so did the second clean review's leftovers. #62 also holds the security recheck's per-run byte budget and line forging, and two round-3 items.

Also merged:
- the Sprint 1 review (#49), on 2026-12-03 at 06:48 UTC;
- the backlog PR for S-021 and S-022 (#61);
- the status PRs #53, #55, #65 and #67.

#66 waits for the maintainer.

Gates as actually applied:

| Gate | Sprint 2 reality |
| --- | --- |
| `ci_gates` | Since #50, the `spl-gates` job checks that the oracle is unchanged, the size in code lines and the story reference. S-021 closed the two blockers (B1, B2) and five hardening items (N3, N4, N7, N8, N9) of S-010's security review. N1 and N2 are S-022, in review (#70); N5, N6 and N10 are in #58. The workflow and the action still come from the pull request itself. |
| `oracle_locked`, `dod_local` | `spl check dod` passes on `main` for S-010, S-013, S-015 and S-021, each with its strengthen commits. It fails for S-014 on the approved one-line exception (5aa8c1d). |
| `clean_context_review` | Done on every PR. Each story PR had its own fresh agent, resumed for later rounds. One agent reviewed the three status PRs #65, #66 and #67. |
| `risk.medium.extra` (security review) | S-014, S-015 and S-021 had it before the merge. S-010's was missed and ran after the merge (#56: `spl move` does not check it). |
| `human_approval` | Merges were delegated to Claude. Pablo decided the S-014 fixture rewrite and its PATH exception on a decision card. Still open with him: the S-014 status exception (#66) and S-020. |

Size under ADR 0009, in code lines at the merge: S-010 491, S-013 283, S-014 547, S-021 403, S-015 599. All are within the limit of 600.

## Retrospective

Roles: one writer thread per story (S-010, S-013, S-014, S-015 and S-021). The orchestrator thread:
- ran the reviews (a fresh agent for each story PR, resumed for later rounds; one agent for #65, #66 and #67);
- merged;
- committed every strengthen commit;
- wrote the Sprint 1 review, the backlog PR and every status PR.

Its own PRs received 19 blocking findings across 5 PRs:
- #49, the Sprint 1 review: 10. One of them came from a reviewer's own earlier suggestion.
- #53: 1.
- #55: 1.
- #61: 5. Three of them were seeded by others: two by the S-010 security report, one by a reviewer's claim that had not been run.
- #66: 2.

Outside #49, 5 were wrong statements, 3 were defects in acceptance criteria the orchestrator wrote (all in #61), and 1 was a process breach: a story status set by hand without the maintainer's approval (#66). This review's own first round blocked 10 more claims.

What worked:

1. **A separate security review for risk medium.** It found blockers that the clean review had not:
   - S-010: a NUL byte that hides code from the size gate, and symlinked locked files;
   - S-015: writeback through a planted symlink;
   - S-021: a recount under the pull request's own `.gitattributes`.

   Each was reproduced with a probe before the fix.
2. **Strict tests that fail on the head.** These served as blocker evidence for S-010, S-013, S-014 and S-021. Every story needed strengthening again, S-015 included: 11 strengthen commits on `main`, across 5 stories.
3. **Parallel writers with fast fixes.** The PRs of S-014, S-015 and S-021 were open together from about 09:22 to 11:58 UTC. In that window S-014 waited on Pablo's card after about 09:08, and the usage limit took 10:08 to 11:50. The reviews that overlapped were S-014 with S-015 (about 08:24 to 09:08), then S-015 with S-021. Writers answered a blocker in about 7 to 25 minutes.
4. **A writer stopped on a wrong locked test.** S-014's writer found that its own locked `runHook` helper could not start Node. It stopped and asked instead of editing the test. Pablo approved a one-line exception.

What did not:

1. **The security review was skipped once.** S-010 merged without it, and two bypasses reached `main`. *Proposal:* `spl move` checks `risk.*.extra` (#56).
2. **Suggested fixes regressed again.** A later round caught each of these:
   - S-015's round-1 trust filter, suggested by both reviews, created duplicate issues (AC5).
   - S-021's first version of AC5 followed a suggestion of S-010's security review (N4). It let a merge subject forge a `git log` record. It also failed a merge of `main` that changes a shared locked file; none exists yet.
3. **Orchestrator claims were wrong.** This is the same pattern as Sprint 1: the findings above. Two more wrong claims were in a review brief, and the status reviewer caught them. *Adopted:* the orchestrator's Notes and PR bodies go through a clean review before the merge. Three merged heads also changed after their last clean round, and only the third was orchestrator text:
   - #52's branch was rewritten by its writer, with Pablo's approval, and only the orchestrator checked the result.
   - #57 merged after its writer merged `main` and added a Notes commit (7bed089).
   - #63's last Notes line (b33fb9e), written by the orchestrator, was reviewed only in its status PR (#67).

   *Proposal:* any commit after the last clean round, by the writer or the orchestrator, gets a verify round before the merge.
4. **No path for an approved oracle exception in the local DoD.** *Proposal:* #64.
5. **Harness text in a fixture.** S-014's spec commit pinned a transcript recorded from the real CLI. It held the harness system prompt and the environment's skill and agent listings, in a public branch. The orchestrator found it before the clean review, and the branch was rewritten with Pablo's approval before the merge. The old commits may stay reachable by SHA on GitHub. *Adopted:* minimise captured fixtures before the spec commit.

Incidents (details in the review log):

1. **A reviewer's probe reached github.com.** It ran `git ls-remote` on fake `git@github.com:` remotes, and this environment's git config rewrote them to https. Git made anonymous, read-only requests; no credentials or data were sent. *Adopted:* probes isolate git config (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`).
2. **An unrelated npm package ran.** The orchestrator's `npm ci` in a worktree emptied the shared `node_modules` through a symlink. A bare `npx biome` then fetched and ran the npm package `biome` 0.3.3, an environment-variable manager. It only created an empty `~/.biome`, which was removed. *Adopted:* tools run through `npm run` or `./node_modules/.bin/`, and never `npm ci` in a worktree.
3. **Usage limit.** The account's limit cut the orchestrator at about 10:08 UTC, and two reviewers and the S-014 writer after it. All of them resumed when it reset at about 11:50 UTC.
4. **`spl-gates` failed on #53**, a PR branched before #50, because its head had no `action.yml`. Merging `main` fixed it.

Follow-ups:

- #56: `spl move` checks risk extras.
- #64: approved oracle exceptions in `spl check dod`.
- #58 and #62: hardening left from the S-010, S-021 and S-015 reviews.
- #54: stale config in a PR that branched before `main` tightened it.
- #33: required checks on `main` (owner only).
- S-016 and S-022 are in review (#69 and #70).
- S-017 waits for S-014's status (#66).

S-014's SessionEnd hook can now write a token ledger, but these sessions did not run the plugin. So cost is still not reported (S-017).
