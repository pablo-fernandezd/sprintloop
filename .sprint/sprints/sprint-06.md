---
id: sprint-06
dates: { start: 2026-12-14, end: 2026-12-24 }
goal: "The pilot's first stage runs, safely and measured right: a replica that ran in a container is scored only in a container, only the study's model answers, a story's cost counts every run, a JavaScript benchmark can be scored, and a workflow runs the live checks and each sprint run in GitHub Actions; the pull request judge checks its own report and names changes to what it trusts, and the Stop hook judges the checkout being written and every locked file; the ceremony skills offer the explorer instead of requiring it."
stories: [S-048, S-049, S-050, S-051, S-052, S-053, S-054, S-055]
---

## Planning

Held 2026-12-11, after Sprint 5's review (sprint-05.md). Every story here passes the Definition of Ready, except S-052, which fails it only on S-048 and S-049, planned in this sprint. From this sprint on, the dates are the real ones (ROADMAP.md).

| Story | What | Risk | Starts | Issue |
| --- | --- | --- | --- | --- |
| S-048 | Score a replica that ran in a container only in the scoring container | high | first | #197 |
| S-054 | The pull request judge checks its locked-tests report, and names changes to what it trusts | high | at once | #203 |
| S-053 | The Stop and SessionEnd hooks judge the checkout being written, and every locked file | medium | at once | #202 |
| S-049 | Only the study's model answers a replica's runs | high | when a writer slot is free | #198 |
| S-050 | A story's cost counts every run, and its time is bounded | medium | when a writer slot is free | #199 |
| S-051 | Score a replica whose dependencies hold npm's links | medium | when a writer slot is free | #200 |
| S-055 | The planning, retrospective and stand-up skills offer the explorer instead of requiring it | low | when a writer slot is free | #205 |
| S-052 | Run a benchmark sprint and the live checks in GitHub Actions | high | after S-048 and S-049 merge | #201 |
| S-059 | Give the agent's image a git that the oracle hook accepts | medium | added after planning, at once | #231 |
| S-060 | Let `spl move` replace a story file only through a file it creates itself | medium | added after planning, at once | #238 |
| S-061 | Let the hook launcher run only a Sprintloop that the user's own folders hold | medium | added after planning, at once | #239 |
| S-062 | Install a lock entry only from the package that its folder names | high | added after planning, when the daily usage cap allows | #249 |
| S-063 | Let the hooks read only projects the user owns, and trust only the one the launcher checked | medium | added after planning, when the daily usage cap allows | #250 |
| S-064 | Set up the pilot's key and budget check, and keep a replica whose scoring was cut | high | added after planning, when the daily usage cap allows; before the pilot's key is set | #251 |

S-048 is the sprint's first story: the maintainer approved carrying the finding it fixes from Sprint 5 on that condition (sprint-05.md, Security), and neither the pilot nor its live check runs before it merges. It needs an oracle exception for S-034's tests (its Notes), so its writer starts at once and the card follows its prototype. S-054 and S-053 share no code with the E7 stories, so they start beside it, keeping about three writers open. S-049, S-050, S-051 and S-055 take the next free slots, in that order. S-052 starts last, because its workflow follows S-048's and S-049's docs. Three stories need an oracle exception: S-048 (S-034's tests), S-049 (S-038's) and S-054 (S-022's and S-024's). S-049 may need one more, for S-028's or S-030's tests (its Notes). S-055 expects none, and stops for one only if its prototype fails S-013's or S-025's tests (its Notes). Each is approved by the maintainer on a card, on the exact diff, before its writer commits it. X-014 is the next free record number; the others take the next free ones when they are written.

Where two open stories share a path, whichever merges second merges `main` into its branch:
- S-048, S-049, S-050 and S-051: `src/bench/`, `src/cli/bench.ts` (S-051 aside), `docs/bench/` and `tests/unit/bench/`;
- S-052 and every E7 story: `docs/bench/` and `tests/unit/bench/`;
- S-049 and S-052: S-049's `bench/container/`, whose `build.sh` S-052's workflow runs;
- S-053 and S-054: `src/gates/`, `docs/` and `tests/unit/gates/`, and S-054's `.github/workflows/` and `action/` hold the job that judges S-053's pull request;
- S-053, S-054 and S-055: `docs/`, and S-053 and S-055 also `plugin/README.md`;
- S-053, S-054 and S-055 with every E7 story: their `docs/**` holds `docs/bench/`.

S-054 changes what CI runs. Its bootstrap is planned in its Notes, as Sprint 5's retrospective proposes: none is needed, unless its writer finds that `spl-gates` must run a new script from the base.

**Not stories, but work in this sprint:**
- **The pilot benchmark's first sprint.** One benchmark sprint of 5 to 10 dependent stories, with one or two impossible stories, written in the private `sprintloop-bench` and checked with `spl bench validate` and `spl bench check-reference`. The first stage (E7: one sprint for each condition and replica) needs only this one; the other four follow. It does not wait on any story.
- **The pilot's first stage.** 4 sprint runs (`baseline` and `full`, 2 replicas each), capped at 150 USD, in GitHub Actions of `sprintloop-bench` with S-052's workflow. Its live check job runs first, on one story with the key; whether that story's cost counts toward the cap is asked when the maintainer is told before the run. It waits on S-048 to S-052, on the benchmark sprint, on an account with no server-managed settings (run.md's Known limits), and on the maintainer, who sets the API key and is told before any pilot run starts; no agent starts one on its own (E7). S-052's workflow starts only by hand.
- **The preregistration**, `docs/research/preregistration.md`, written from the first stage, for the maintainer to submit to OSF. It is to claim no difference smaller than the noise measured between replicas of one condition (S-052's Notes).
- **E8's refinement.** E8's stories (the full study, the comparators, the judge of tampering and its human check, the story features for RQ5, the paper) are written for Sprint 7 from the first stage's numbers. Refinement also weighs two candidate conditions from the thread on Anthropic's guidance: a single writer with the skills and no relay from the test author to the implementer, and S-058's review of the oracle before the implementation. Neither enters the study without the maintainer's decision, and the first changes the preregistration.
- **The first release pentest, of v0.2.0** (ADR 12, level 4), after the sprint's stories merge, under `docs/security/rules-of-engagement.md`. The maintainer signs its report and tags v0.2.0 (`spl check release 0.2.0`).

If the sprint runs late, the pentest and v0.2.0 move to Sprint 7 first, then S-053. S-055 is in this sprint by the maintainer's decision of 18:49 UTC (Notes, Added after planning), so moving it is the maintainer's decision. A slip in S-048 to S-052 moves the pilot, and with it the preregistration and E8's refinement; the abstract is due 4 March 2027.

## Notes

- **The sprint's goal** was chosen by the maintainer on a decision card in the project's orchestrator thread on 2026-12-11 at 18:28 UTC ("Piloto + hallazgos medios": the pilot's fixes and first stage, with S-053 and S-054 in parallel, and the paper in Sprint 7). The roadmap's v0.2 and v0.3 rows and E8 change with it: the paper (E8) moves to Sprint 7, because the pilot it needs has not run. The goal's last clause, on the ceremony skills, was added with S-055 after the decision of 18:49 UTC (Added after planning, below).
- **Second-model review.** S-048, S-049, S-052 and S-054 are risk high, so each gets a second-model review as well as the clean and security reviews. The pull request names each reviewer by role, never by model.
- **The sprint's security review** (ADR 12, level 3) runs at this sprint's review, by hand until S-044 merges, as in Sprint 5.
- **Still open with the maintainer:** protecting `main` (#33), turning on private vulnerability reporting (#195), deleting Sprint 5's leftover branches, the API key for the pilot, and the OSF account and the preregistration's authors (E7).
- **Added after planning.** S-055 and S-052's AC5 come from the maintainer's decision on a card in the project's thread on Anthropic's guidance, on 2026-12-11 at 18:49 UTC ("Dos al Sprint 6, resto al backlog"). The same decision put S-056 (a blocking rule and a cap on review rounds), S-057 (the oracle-quality checklist in the test author) and S-058 (a review of the oracle before the implementation) in the backlog (Sprint 7 or later; their `sprint` field is 7, as for S-041, S-042 and S-044).
- **Added after planning: S-059.** Writing the pilot's first benchmark sprint showed that the agent's image (S-030, Debian bookworm) carries git 2.39, while the oracle hook needs git 2.41 or later whenever a story is in progress (S-047), so under `full` every tool call of a run would be blocked. The maintainer added S-059 to this sprint on a decision card in the project's orchestrator thread on 2026-12-13 at 01:45 UTC ("Sí, al Sprint 6"). The pilot's first stage waits for it. Its issue is #231, created by hand like the others.
- **Added after planning: S-060 and S-061.** The v0.2.0 pentest (`docs/security/pentests/0.2.0.md`) found two `medium` findings, recorded privately under ADR 12's Disclosure. The maintainer chose to fix both in this sprint, before v0.2.0 is tagged, on a decision card in the project's orchestrator thread on 2026-12-13 at 10:53 UTC ("En el Sprint 6, antes del tag"). S-060 changes how `spl move` writes a story file, and S-061 where the plugin's hook launcher looks for `spl`. They share no path, so both start at once. v0.2.0 is tagged after both merge. Their issues are #238 and #239, created by hand like the others.
- **v0.2.0.** S-060 merged in #241 and S-061 in #242 on 2026-12-13, and the pentest report then marked their findings `fixed`. The release pull request set the version to 0.2.0 on `main`; `spl check release 0.2.0` passes. These sessions cannot push a tag or create a GitHub release, so the maintainer tags v0.2.0 and publishes the release, not on npm.
- **Added after planning: S-062 to S-064.** Sprint 6's security review (ADR 12, level 3, of `75d1494..ecb6e55`) found findings rated `high` and `medium`, recorded privately under ADR 12's Disclosure; its hardening findings are public in #247, and `docs/security/threat-model.md` now describes the code at v0.2.0 (#248). The maintainer chose to fix the `high` and `medium` ones in this sprint, and the `low` and hardening ones in Sprint 7, on a decision card in the project's orchestrator thread on 2026-12-13 at 23:00 UTC ("Altos y medios en el Sprint 6"). On a second card at the same time the maintainer chose how the pilot's key is protected ("Clave aparte y repo sin agentes"), which S-064 writes into the pilot's guide. S-062 changes the judge's install filter, S-063 the hooks' choice of project, and S-064 the pilot's workflow and guide; they share no code path, and each starts when the daily usage cap leaves room for a writer. The pilot's key is not set before S-064 merges. Their issues are #249, #250 and #251, created by hand like the others.
- **Issues.** #197 to #203 and #205 were created by hand with the `spl:id` marker, in the format `spl sync push` writes plus a "Generated by" footer, on milestone "Sprint 6", and S-056 to S-058's #206 to #208 on milestone "Sprint 7". `spl sync` cannot run from these sessions (#74).
