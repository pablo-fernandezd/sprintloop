# 13. Reviews block on named classes, and a person decides after a number of rounds

Date: 2026-12-22 · Status: proposed

## Context

The clean-context review is a gate: a pull request merges when its last round finds nothing that blocks. Until now nothing said what may block. A reviewer who is asked to find problems always finds one, so each round could find something new, and nothing ended the rounds.

Of the 25 stories that merged in Sprints 5 and 6, most needed one or two rounds. Seven still had a blocking finding in round 3 or later: S-031, S-033, S-045, S-046, S-047, S-053 and S-054. S-045 took 18 rounds. Many of its late findings were real, but broke no acceptance criterion: they were about reports written on purpose to pass a check that its README describes as a guard against accidents.

ADR 8 lets reviewers strengthen a weak oracle, and the merge rule relies on "no blocker in the last round". Both need a definition of a blocker.

## Decision

1. **A finding blocks only if it breaks one of three things**, and the report names which:
   - `AC<n>`: an acceptance criterion of the story. A surviving mutant that breaks a criterion counts. So does a regression, under the criterion of the earlier story that it breaks.
   - `boundary`: a security boundary that the story or ADR 12 names. A breach of ADR 12's Disclosure rules is one, and in a project without that ADR, so is a breach of its own secure-coding rules.
   - `rule`: a rule in `.sprint/workflow.yaml`.
2. **Every other finding is a follow-up.** It is reported, and fixed in the same pull request or filed as an issue, but it does not hold the merge. A security finding is recorded where ADR 12's Disclosure says.
3. **A surviving mutant is settled by ADR 8's strict test.** If the test passes on the head, the finding is closed and needs no rework. If it fails, the story goes back to its writer.
4. **Review rounds have a cap**, `review.max_rounds` in `.sprint/workflow.yaml`: 3, chosen by the maintainer (Pablo, 2026-12-22 17:33 UTC, "3 rondas"). After each round, each reviewer's counts are recorded with `spl ledger add-review` and committed on the story's branch, whose ledger the gate reads. One blocking finding in a round of the pull request numbered at the cap or later is enough: the gate `review_cap` then refuses the move from `in_review` to `in_progress`.
5. **A person then decides**: one more round, a smaller story, or something else. Going on is an exception under ADR 10, recorded as a `status_transition` record for that story and that move on the default branch. Once the story's branch has merged the default branch, it lets that story make that move from then on; removing the record from the default branch closes the move again. It also carries the move past a wrong `review.max_rounds` and a ledger that cannot be read, and the output still shows both.
6. **The ledger holds counts only.** A finding's text stays in the pull request, or in private where ADR 12's Disclosure says so.
7. The review of the acceptance tests before the code (stage `oracle`) is recorded in the same way and does not count toward the cap.

## Calibration

A sample of 12 findings that blocked in Sprints 5 and 6, from the public review summaries. The maintainer approved this classification on a card (Pablo, 2026-12-22 17:33 UTC, "Sí, como está en el archivo").

| Story, round, pull request | What blocked | Class |
| --- | --- | --- |
| S-035, round 1, #150 | A block of 20 to 39 characters moved to another file counted as rework; the story says 20 is enough to count as moved | AC3 |
| S-033, round 1, #144 | Only the first of the two runs of the regression command had its exit code checked | AC2 |
| S-047, round 4, #181 | The hook blocked projects with no story in progress when git was old or missing | AC2 |
| S-062, round 1, #253 | The notice did not name every lockfile entry that the filter refuses | AC2 |
| S-031, round 1, #169 | A large diff made the review prompt too long to start, and the whole replica stopped | AC3 |
| S-033, round 3, #144 | A command run as root changed a file's owner by its path, not through the file it had opened | boundary |
| S-050, round 1, #218 | The writer's settings were read through links and with no size limit | boundary |
| S-031, round 7, #169 | The runner kept each run's whole output in memory, so very large outputs could stop it | boundary |
| S-025, round 2, #112 | The pull request said that the oracle had not changed, but an approved exception had changed it | rule |
| S-053, round 5, #210 | One evidence line in the pull request listed the wrong files; the code had no blocker | follow-up |
| S-049, round 1, #223 | One sentence in the docs said where an error shows, and was wrong | follow-up |
| S-045, round 17, #156 | A report written on purpose could show an id that the check misses; the README says that the check covers accidents only | follow-up |

Nine would still block, and three would not. The eighth and ninth were close calls between their class and a follow-up.

For the cap, the same sprints show how many of their 25 merged stories had a blocking finding at that round or later:

| Cap | Stories that would have reached a person |
| --- | --- |
| 2 | 11: the seven below, S-025, S-035, S-038 and S-051 |
| 3 | 7: S-031, S-033, S-045, S-046, S-047, S-053 and S-054 |
| 4 or 5 | the same 7, one or two rounds later |

So a cap of 3 leaves alone every story that converged by itself, and a higher one only delays the same decision. These counts use the older, wider meaning of "blocking".

## Consequences

A story that does not converge reaches a person after a known number of rounds, so the cost of its review has a limit that someone chose.

Some true findings will merge as follow-ups. That is the point of the rule: each one is written down, and the sprint review and the sprint's security review (ADR 12, level 3) still see them.

Limits:
- The cap counts what was recorded. The ledger is self-reported, like its other lines: a round that nobody records does not count. A ledger that cannot be read, a line that is not JSON or a damaged `review_round` line makes the gate fail. A wrong line of another kind, or with no kind, does not. A story with no round recorded passes, and the gate says so.
- The cap is read from the checkout. `spl check pr` asks for a label when a pull request changes the `gates` key of `workflow.yaml`, not when it changes `review` or `transitions`, which places the gate.
- The cap stops a status move, not a commit. A writer who does not move the story back is stopped only by the instructions of the `verify` skill.
- The class of a finding is the reviewer's judgement. The sample above is there to keep it steady.
- The benchmark's own limit on review rounds (S-031) is separate and does not change. Its `full` condition uses this reviewer, so the preregistration names the version used.
