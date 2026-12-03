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

Goal met:
- The plugin installs: S-011 and S-012, both merged in Sprint 1.
- Its hooks enforce the oracle and the Definition of Done locally: S-014, #52.
- Its skills run the ceremonies, DoR included: S-013, #51.
- CI applies the PR gates: S-010, #50, hardened by S-021, #63.

Not done:
- S-019, the Bash cases left over from S-008. It is held until Pablo decides on S-020, the oracle integrity guard.
- S-014's story file. It reaches `merged` only through a maintainer exception (#66), because `spl check dod` cannot accept an oracle change that the maintainer approved (#64).

| Story | PR | Clean rounds | Security rounds | Mutants the locked tests killed (round 1) | Strengthen commits |
| --- | --- | --- | --- | --- | --- |
| S-010 | #50 | 3 (round 1 blocked) | 1, after the merge (missed, #56): 2 blockers, fixed forward by S-021 | 40 of 58 | 13d8a50, 85f7a61 |
| S-013 | #51 | 3 (round 1 blocked) | - (risk low) | missed 10 of 37 that break an AC | aecfc87, b6d7587 |
| S-014 | #52 | 4 (round 1 blocked) | 2, no blocker | 39 of 52 | a61aea5, e04530e (first 7e80a9f, 1c94075) |
| S-021 | #63 | 2 (round 1 blocked) | 3: 1 blocker in the first | 36 of 53 | 33181cb, 8075eae |

Pulled in from Sprint 3: S-015, #57. It had 3 clean rounds (rounds 1 and 2 blocked) and 3 security rounds, with 1 blocker in the first. The locked tests killed 43 of 58 mutants. Strengthen commits: d12cbc4, fe4ca59, 0f88c25.

Also merged:
- the backlog PR for S-021 and S-022 (#61);
- the status PRs #53, #55, #65 and #67.

#66 waits for the maintainer.

Gates as actually applied:

| Gate | Sprint 2 reality |
| --- | --- |
| `ci_gates` | Since #50, the `spl-gates` job checks that the oracle is unchanged, the size in code lines and the story reference. S-021 closed the bypasses its security review found. The workflow and the action still come from the pull request itself; S-022 is in progress. |
| `clean_context_review` | Done on every PR, status PRs included, by a fresh agent per PR. The same reviewer was resumed for later rounds. |
| `security_review` (risk medium) | S-014, S-015 and S-021 had it before the merge. S-010's was missed and ran after the merge (#56: `spl move` does not check it). |
| `human_approval` | Merges were delegated to Claude. Pablo decided the S-014 fixture rewrite and its PATH exception on a decision card. Still open with him: the S-014 status exception (#66) and S-020. |

Size under ADR 0009, in code lines at the merge: S-010 491, S-013 283, S-014 547, S-021 403, S-015 599. All under the limit of 600.

## Retrospective

Roles: one writer thread per story (S-010, S-013, S-014, S-015 and S-021). The orchestrator thread ran the reviews, each by a fresh agent, merged, committed every strengthen commit, and wrote the backlog PR and every status PR. Its own PRs received 9 blocking findings across 4 PRs:
- #53: 1;
- #55: 1;
- #61: 5;
- #66: 2. One was a false "four rounds approved"; the other was a status set by hand without the maintainer's approval.

What worked:

1. **A separate security review for risk medium.** It found blockers that the clean review had not:
   - S-010: a NUL byte that hides code from the size gate, and symlinked locked files;
   - S-015: writeback through a planted symlink;
   - S-021: a recount under the pull request's own `.gitattributes`.

   Each was reproduced with a probe before the fix.
2. **Strict tests that fail on the head.** These served as blocker evidence for S-010, S-014 and S-021. Every story needed strengthening again, S-015 included: 13 strengthen commits in 5 stories.
3. **Parallel writers with fast fixes.** S-014, S-015 and S-021 were in review at the same time. Writers answered a blocker in about 7 to 25 minutes.
4. **A writer stopped on a wrong locked test.** S-014's writer found that its own locked `runHook` helper could not start Node. It stopped and asked instead of editing the test. Pablo approved a one-line exception.

What did not:

1. **The security review was skipped once.** S-010 merged without it, and two bypasses reached `main`. *Proposal:* `spl move` checks `risk.*.extra` (#56).
2. **Fixes suggested in review regressed again.** A later round caught each of these:
   - S-015's round-1 trust filter, suggested by both reviews, created duplicate issues (AC5).
   - S-021's fixes for its security items broke merges of `main` and let a merge subject forge a `git log` record.
3. **Orchestrator claims were wrong.** This is the same pattern as Sprint 1: the 9 findings above. *Adopted:* every orchestrator-written Note and PR body is checked by a clean review before the merge.
4. **No path for an approved oracle exception in the local DoD.** *Proposal:* #64.
5. **Harness text in a fixture.** S-014's spec commit pinned a transcript recorded from the real CLI. It held the harness system prompt and the environment's skill listings, in a public branch. It was found in review before the merge, and the branch was rewritten with Pablo's approval. The old commits may stay reachable by SHA on GitHub. *Adopted:* minimise captured fixtures before the spec commit.

Incidents:

1. **A reviewer's probe reached github.com.** It ran `git ls-remote` on fake `git@github.com:` remotes, and this environment's git config rewrote them to https: anonymous and read-only, nothing sent. *Adopted:* probes isolate git config (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`).
2. **An unrelated npm package ran.** The orchestrator's `npm ci` in a worktree emptied the shared `node_modules` through a symlink. A bare `npx biome` then fetched and ran the npm package `biome` 0.3.3, an environment-variable manager. It only created an empty `~/.biome`, which was removed. *Adopted:* tools run through `npm run` or `./node_modules/.bin/`, and never `npm ci` in a worktree.
3. **Usage limit.** From about 10:08 to 11:50 UTC on 2026-12-03, the account's limit stopped the orchestrator, two reviewers and a writer at once. That is about 1 h 42 min.
4. **The first `spl-gates` runs failed on PRs branched before #50**, because the head had no `action.yml`. Merging `main` fixed it.

Follow-ups:

- #56: `spl move` checks risk extras.
- #64: approved oracle exceptions in `spl check dod`.
- #58 and #62: hardening left from the S-021 and S-015 reviews.
- #54: stale config in a PR that branched before `main` tightened it.
- #33: required checks on `main` (owner only).
- S-022 and S-016 are in progress.
- S-017 waits for S-014's status (#66).

S-014's SessionEnd hook can now write a token ledger, but these sessions did not run the plugin. So cost is still not reported (S-017).
