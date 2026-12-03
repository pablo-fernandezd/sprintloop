---
id: sprint-04
dates: { start: 2027-01-25, end: 2027-02-05 }
goal: The evaluation harness prepares, runs and scores a replica offline with stub agents; approved exceptions are readable by spl; the PR judge runs no code of the head.
stories: [S-023, S-024, S-025, S-026, S-027, S-028, S-029, S-030, S-036, S-037]
---

## Planning

Held 2026-12-03, after the merge of the E7 refinement (#82). Every story here passes the Definition of Ready, or fails it only on a dependency planned in this sprint.

| Story | What | Risk | Depends on, in this sprint | Issue |
| --- | --- | --- | --- | --- |
| S-026 | Benchmark format and `spl bench validate` | low | - | #86 |
| S-037 | `--no-oracle` for the Definition of Done and the Stop hook | medium | - | #92 |
| S-029 | Score a replica | medium | S-026 | #89 |
| S-027 | Prepare a replica | medium | S-026, S-037 | #87 |
| S-028 | Run the writer story after story | medium | S-027 | #88 |
| S-036 | Record each run | low | S-028 | #91 |
| S-030 | Agent container and hardened host steps | high | S-036 | #90 |
| S-023 | Approved exceptions readable by `spl` (absorbs #64) | medium | - | #83 |
| S-024 | A judging job that runs no code of the head | high | - | #84 |
| S-025 | Model and effort per role, measured | medium | - | #85 |

E7's critical path runs S-026 and S-037, then S-027 and S-029, then S-028, S-036 and S-030. S-026 and S-037 start at once. S-023, S-024 and S-025 run beside it, keeping about three writers open at a time so that each PR gets its reviews without waiting. S-023 and S-037 both change `src/gates/` and `src/cli/`: whichever merges second merges `main` into its branch.

If the sprint runs late, S-030 moves to Sprint 5 first (E7's schedule risk), then S-025. The pilot depends on E7, so a slip there moves the pilot and the abstract (4 March 2027) with it.

## Notes

- **Open with the maintainer:** the v0.1.0 release under an exception, where the pilot benchmark's data lives (S-033), S-020, and E7's open questions (where the pilot runs, its budget, the OSF account). S-019 stays held until S-020 is decided.
- **E9.** Nothing from E9 is brought forward: no research profile is planned before v0.4, and E7's conditions do not include one.
- **Issues.** #83 to #92 were created by hand with the `spl:id` marker, in the format `spl sync push` writes, because `spl sync` cannot run from these sessions (#74). A later real `spl sync push` adopts them by the marker.
