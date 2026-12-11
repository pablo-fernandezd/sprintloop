---
id: sprint-05
dates: { start: 2027-02-08, end: 2027-02-19 }
goal: "The harness is ready for the pilot: the agent's container reaches only the model API, scoring runs in a container with no network, a story can get a clean-context review in the run, and a benchmark is checked against its reference solutions; every pull request gets automatic security checks, and each release from v0.2.0 is pentested."
stories: [S-025, S-031, S-032, S-033, S-034, S-035, S-038, S-040, S-043, S-045]
---

## Planning

Held 2026-12-05, after Sprint 4's review (sprint-04.md). Every story here passes the Definition of Ready, or fails it only on a dependency planned in this sprint (S-032 on S-035).

| Story | What | Risk | Depends on, in this sprint | Issue |
| --- | --- | --- | --- | --- |
| S-038 | The agent's container reaches only the model API, through a proxy that holds the key | high | - | #139 |
| S-034 | Score in a container with no network | high | - | #137 |
| S-033 | Check a benchmark against its reference solutions, and record its expected tests | medium | - | #136 |
| S-031 | Clean-context review rounds in the runner | medium | - | #134 |
| S-035 | Rework across a replica's stories | low | - | #138 |
| S-032 | Summarise results per condition with confidence intervals | low | S-035 | #135 |
| S-040 | The limits of coding agents, and what a person must check | low | - | #140 |
| S-043 | Security checks on every pull request in CI | medium | - | #141 |
| S-045 | Pentest each release under written rules of engagement | medium | - | #142 |
| S-025 | Model and effort per role, measured (carried over from Sprint 4) | medium | - | #85 |

The pilot needs four of these. E7 keeps host runs to development with stubs until S-030, S-034 and S-038 have merged. The `full` condition includes the clean-context review, which S-031 adds to the runner. And each pilot sprint must pass S-033's reference check. So S-038, S-033 and S-031 start at once. S-040, which is short and feeds the paper's threats to validity, takes the first free writer slot. S-034 starts when S-038 merges, because both change `bench/container/` and both need three reviews. S-035 (rework) and then S-032 (the summary per condition) work on the pilot's results, so they can follow its run. S-043 and S-045 run beside the E7 stories, keeping about three writers open at a time.

Where two open stories share a path, whichever merges second merges `main` into its branch:
- every E7 story: `src/bench/`, `src/cli/bench.ts`, `docs/bench/` and `tests/unit/bench/`;
- S-038 and S-034: `bench/container/`;
- S-043 and S-045: `docs/security/`, `plugin/agents/`, `templates/` and `src/program.ts`, and S-045's `src/cli/` holds S-043's `src/cli/security.ts`;
- S-045 and every E7 story: S-045's `src/cli/` holds `src/cli/bench.ts`;
- S-045 and S-025: `plugin/agents/`, `plugin/skills/`, `.sprint/workflow.yaml` and `src/workflow/`;
- S-043 and S-025: `plugin/agents/`;
- S-025, S-043 and S-045: all of `tests/unit/`, which also holds every E7 story's `tests/unit/bench/`.

S-043's scope holds the CI workflow and the judge's action, which S-024 built, so its reviews also check that the judge still runs no code of the head.

**Not stories, but E7 work in this sprint** (E7.md): the pilot benchmark, written in the private `sprintloop-bench` repository; the pilot run, 5 sprints × 2 conditions × 2 replicas; and the preregistration. They wait on the following:
- **S-030's image, built for real.** A person builds the image and runs it once on a rootful Docker host before the first real replica (#131, item 1). *Proposal:* GitHub's hosted runners have such a daemon, so a CI job that builds the image and runs one stub replica in it could do this check on every change to `bench/container/`. It changes `.github/workflows/`, which no E7 story's scope holds, so it would be a separate small PR.
- **Where the pilot runs and its budget**: decided by the maintainer (E7's "Maintainer decisions on the pilot": GitHub Actions of `sprintloop-bench`, a first stage capped at 150 USD). The OSF account stays an open question. The pilot never runs from the agent sessions that develop Sprintloop, which have no Docker daemon and no API key.
- **Server-managed settings.** The account that runs the pilot must have none (run.md's Known limits).

If the sprint runs late, S-032 and S-035 move first, because the pilot's results can be summarised after it runs. S-043 and S-045 are in this sprint by the maintainer's choice of 2026-12-04 ("Lo esencial en Sprint 5"), so moving either one is the maintainer's decision. A slip in S-038, S-034, S-033 or S-031 moves the pilot, and the abstract is still due on 4 March 2027.

## Notes

- **Carried over.** S-025 waits on the maintainer's card about its AC3 test (X-007 reserved; sprint-04.md, Review). Its story file keeps `sprint: 4`, where it was planned, and #85 stays on the Sprint 4 milestone. `spl report sprint-05` lists it because this file names it.
- **Second-model review.** S-034 and S-038 are risk high, so they get a second-model review as well as the clean and security reviews. The pull request names each reviewer by role, never by model.
- **The sprint's security review.** E12 asks for a security review of the sprint as a whole at each sprint review from Sprint 5 on, by hand until S-044 merges. Sprint 5's review includes one.
- **Lessons in the briefs.** Sprint 4's retrospective is in the shared writer brief: the classes of input to test for any host step that reads a tree the agent controls, every pin checked from a source read in the session, strict files that run on GitHub's runner, and `main` merged before each review round.
- **Still open with the maintainer:** S-025's card; S-020, which S-019 waits on; E7's open questions above; requiring `check` and `spl-verdict` on `main` (#33); and publishing the v0.1.0 release.
- **Issues.** #134 to #142 were created by hand with the `spl:id` marker, in the format `spl sync push` writes plus a "Generated by" footer, on milestone "Sprint 5". `spl sync` cannot run from these sessions (#74).

## Review

Held 2026-12-10. The sprint was planned for 2027-02-08 to 2027-02-19 and was built from 2026-12-05 to 2026-12-10. Work stopped twice: from 2026-12-06 16:45 UTC to 2026-12-09 09:25 UTC on the account's weekly usage limit, and from 2026-12-09 22:44 UTC by the maintainer's pause, which let only the three stories in flight finish and was set to end at 17:00 Madrid time on 2026-12-10 (16:00 UTC); this review started at about 21:00 UTC.

All ten planned stories and two pulled-in ones merged, and each part of the goal was met in code:
- **The agent's container reaches only the model API.** S-038, #164 (first opened as #160): a proxy in its own container holds the key and passes only `POST` to `/v1/messages` and `/v1/messages/count_tokens`, and the agent's container sits on an internal network whose only peer is the proxy.
- **Scoring runs in a container with no network.** S-034, #176: `spl bench score --container`.
- **A story can get a clean-context review in the run.** S-031, #169: `spl bench run` gives each story review rounds by a reviewer with a fresh context, and reworks on a blocker.
- **A benchmark is checked against its reference solutions.** S-033, #144: `spl bench check-reference`.
- **Every pull request gets automatic security checks.** S-043, #149: the `spl-security` job runs a dependency audit, a secret scan of the diff and static analysis, and prints the new runtime dependencies. It is not yet a required check: `main` still has no branch protection (#33).
- **Each release from v0.2.0 is pentested.** S-045, #156: written rules of engagement, a pentester agent and a report format. The first pentest runs before v0.2.0.

The other planned stories: S-035 (rework across a replica's stories, #150), S-032 (results per condition with confidence intervals, #166), S-040 (the limits of coding agents and what a person must check, #145), and S-025 (model and effort per role and task, measured; carried over from Sprint 4, #112).

S-046 (#179) and S-047 (#181) were pulled in on 2026-12-09, after the maintainer proposed hardening the oracle (both risk high). S-046 runs the head's install scripts, build and tests in CI where they cannot reach the network, `sudo`, Docker or the runner's own files. S-047 locks the oracle by comparing the protected files with `HEAD` after every tool call, whatever wrote them. Neither was added to this file's front matter, so `spl report` lists them as pulled in.

The pilot has not started. It waits on the same things as at planning: S-030's image, now with S-038's proxy and S-034's scorer, built and run once on a host with a Docker daemon (#131, item 1; no session here has one, so every container test runs a stub `docker`); the pilot benchmark in the private repository; the preregistration; and the maintainer's go-ahead with the API key. Since this review it also waits on BENCH-1's fix (Security, below), which is Sprint 6's first story, S-048.

**Usage.** `spl report sprint-05` shows sessions, tokens and estimated cost for all twelve stories, from the writer threads' session records, added in this review. They used about 747 million tokens, 98% of them cache reads, and about 281 USD at API list prices. S-046 used the most tokens (129 million, about 39 USD) and S-045 cost the most (128 million, about 52 USD); S-040 used the least (13 million, about 5 USD). S-025's line counts its whole thread, which began in Sprint 4. As before, these are the writer threads only: the reviewers run in the orchestrator's thread, and no story's line counts them. The report's own "Review rounds" and "Rework" columns count status moves in each story file, so they differ from the review rounds in the table below. The report's gate failures are of two kinds. S-031's, S-033's and S-038's `pr_opened` failures are a manual gate, recorded because `spl move` ran without `--confirm` (#81). S-025's and S-035's `dod_local` failures are real: each Definition of Done failed once when its writer tried to move it to `verified` (2026-12-09 10:24 UTC and 2026-12-05 08:45 UTC).

| Story | PR | Risk | Clean rounds | Security rounds | Second-model rounds | Mutants (round 1) | Strengthen commits on `main` (strict files) | Code lines |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S-025 | #112 | medium | 4 (rounds 1 and 2 blocked; round 1 in Sprint 4, round 2 on the PR body) | 4 (round 1 in Sprint 4) | - | 47; 12 that break a criterion survived | 4 (7) | 539 |
| S-031 | #169 | medium | 9 (rounds 1 to 3, 6 and 8 blocked) | 9 (rounds 1 to 8 blocked) | - | 12; the locked tests killed 5, and 5 that break a criterion survived | 10 (13) | 600 |
| S-032 | #166 | low | 3 (round 1 blocked) | - | - | not counted; 9 that break a criterion survived | 2 (2) | 548 |
| S-033 | #144 | medium | 6 (rounds 4 and 5 blocked, round 5 on a test only) | 5 (rounds 1 and 3 blocked) | - | 36; the locked tests killed 28, and 6 that break a criterion survived | 4 (4) | 540 |
| S-034 | #176 | high | 1 | 1 | 1 | not counted; 4 that break a criterion survived | 1 (1) | 229 |
| S-035 | #150 | low | 3 (rounds 1 and 2 blocked) | - | - | not counted; 5 that break a criterion survived | 3 (3) | 346 |
| S-038 | #164 | high | 4 (round 1 blocked, on #160) | 4 (round 1 blocked, on #160) | 4 (round 2 blocked) | not counted; none that break a criterion survived | 0 | 455 |
| S-040 | #145 | low | 2 | - | - | not counted; 6 that break a criterion survived | 1 (1) | 0 |
| S-043 | #149 | medium | 2 | 2 | - | not counted; 15 that break a criterion survived | 1 (2) | 598 |
| S-045 | #156 | medium | 18 (rounds 1 to 4, 6 to 8 and 11 to 18 blocked) | 18 (all blocked) | - | not counted; 13 that break a criterion survived | 17 (34) | 600 |
| S-046 | #179 | high | 9 (rounds 1 to 4 and 8 blocked) | 8 reported (rounds 1 to 3, 5 and 8 blocked) | 9 (rounds 1 to 3 and 8 blocked) | not counted; 10 that break a criterion survived | 10 (23) | 327 |
| S-047 | #181 | high | 8 (rounds 1 to 4 and 7 blocked) | 7 reported (rounds 1, 2, 4 and 7 blocked) | 8 (round 1 blocked) | 21; the locked tests killed 12, and 4 that break a criterion survived | 10 (23) | 527 |

Mutants are the clean reviewer's round 1 set; "not counted" means the reviewer listed the survivors but not the total. Every surviving mutant that breaks a criterion was killed by that round's strict files, except in S-038's round, where none survived, and S-046's SH3 and SH4 (below). S-046's count leaves out three more survivors of its round 1: SH21 (the private `/tmp`), which the second-model reviewer's strict file in the same commit killed, and SH3 and SH4 (the Docker socket), which no machine here could exercise. S-045's round 19 (clean and security) stopped on the usage limit before reporting. S-046's security round 4 and S-047's security round 3 left no report: they were running when the shared container was lost (Incidents, item 2), and the next rounds checked the same heads' fixes. S-047's clean round 1 has a report but no log row. Each strengthen commit has the exact subject; the 63 commits add 113 strict files, and S-025's first (915001c) was made in Sprint 4 and reached `main` with #112. Code lines are counted under ADR 0009, as `spl check pr` counts them, at each PR's merged head against its merge base. Each is within the limit of 600, and S-031 and S-045 reached it. S-046's 327 leave out the 130 lines that its bootstrap PR (#185) put on `main` first, so the story's own count was 457.

Approved exceptions (ADR 0010), each decided on its own card unless said otherwise:
- X-009: S-038 changes four S-030 test files for the proxy (beefe06; 2026-12-06, "Aprobar la lista de e34feae", then "Rehacer la rama sin esas cadenas"). The record names S-030, so `spl report` counts it there.
- X-007: S-025's AC3 test asks for `WebSearch` and `WebFetch` in `disallowed-tools`, not Grep and Glob, so the explorer can search (1522f1b; 2026-12-09, "Aprobar el cambio (X-007)").
- X-010: S-025's WebFetch self-check stays offline (3a50922; 2026-12-09, "Aprobar el cambio (X-010)").
- X-011: S-046 changes nine S-022 and S-024 tests for the isolated job (be50111; 2026-12-09, "Aprobar el cambio"). X-012 (a2ba6a1) fixes one stub that X-011 changed and was approved under the same card.
- X-013: S-031's locked test's stub `docker` answers S-038's proxy (a72f942; 2026-12-09, "Aprobar el cambio (S-031)").

Three more exceptions have no record: S-035's spec commit was amended to add a fixture that `.gitignore` had dropped, after the code was written and before the first push (2026-12-06); S-045 merged without a last round that found no blocker (2026-12-09, "Fusionar #156 ahora"); and this sprint closed with BENCH-1 open, carried to Sprint 6 (2026-12-11, Security, below). The first two are in their stories' Notes, and the third in S-048's, Sprint 6's first story. X-014 is the next free number.

Also merged:
- #143: Sprint 4's review and this sprint's planning;
- #158 and #184: the `check` job's and the locked tests' time limits (to 20 and then 30 minutes);
- #185: S-046's bootstrap, the base-side files that the isolated job runs;
- #161, #165, #168 and #177: the records X-009, X-007, X-010 and X-013 (X-011 and X-012 reached `main` with #179);
- the status PRs #146, #148, #154, #159, #163, #171 (with the maintainer's pilot decisions in E7), #172, #175, #183, #186, #187 and #188.

Gates as actually applied:

| Gate | Sprint 5 reality |
| --- | --- |
| `ci_gates` | From #149 on, CI has five jobs: `check`, `spl-locked-tests`, `spl-gates`, `spl-verdict` and `spl-security`. `main` still has no branch protection (#33), so before each merge the orchestrator checked by hand that the newest run on the head was green on every job and that `spl-gates`' `tests` line showed no skip. At all 31 merged heads the newest run of each job was a success. #179 was reviewed for nine rounds on a CI that was red by design, because the isolated job runs the base's script, which `main` did not have until #185 merged; it merged on its first green run. A pushed fix or an edited PR body cancels the running CI: 98 runs were cancelled on 2026-12-09 alone, and `main`'s push runs were cancelled for six merges (#155). |
| `oracle_locked`, `dod_local` | Every story's spec commit holds only locked files. Reviewers added strict tests in 63 strengthen commits, in every story but S-038. In S-033 and S-045 a committed strict test failed on the head, and the story went back to `in_progress` (ADR 0008 rule 5); in S-045 that happened in every round from 7 to 18. In S-046 and S-047 the reviewers' failing strict tests were committed only once the writer's fix passed them. The maintainer approved five oracle changes on cards (X-007, X-009, X-010, X-011 and X-013), a sixth under X-011's card (X-012), and S-035's amended spec commit without a record. `spl check dod` was not run for this review. |
| `clean_context_review` | Done on every PR, including the status PRs, the records and the CI changes; #185's was #179's round 9 clean review, which checked its commit. Some PRs merged with a last commit that no review saw: wording fixes the reviewer had given (#145), round 2's tests, docs and body fixes (#149), round 3's small fixes (#150), strict files only (#112, #176), and a merge of `main` (#164, #179). Six status PRs (#146, #154, #171, #172, #175 and #183) also merged at a fix made after their review. S-045 merged after round 18's fixes with no review of them: its round 19 was cut off and the maintainer chose to merge on a card. |
| `risk.medium.extra` (security review) | Every medium and high story had one. |
| `risk.high.extra` (second-model review) | All four high stories had one: S-034 once, S-038 four times, S-046 nine times and S-047 eight times. It blocked on S-038 (round 2), S-046 (rounds 1 to 3 and 8) and S-047 (round 1). |
| `human_approval` | Merges were delegated to the orchestrator, except #156, which auto mode refused and the maintainer chose to merge on a card. On cards, Pablo decided where the pilot runs and its first budget, S-035's spec-commit exception, X-007, X-009, X-010, X-011 and X-013 (X-012 under X-011's card), S-045's scope and merge, S-038's host-side limits, the hardening of the oracle (S-046 and S-047, "Las dos, con mis ajustes"), S-046's bootstrap ("PR pequeña a main primero"), its open limit B3 ("Límite abierto e historia nueva"), and carrying BENCH-1 to Sprint 6 (2026-12-11, "Llevarlo al Sprint 6"). In messages, the maintainer paused the work and set one push per review round. |

**Security review of the sprint (ADR 12, level 3).** The first one, by hand until S-044 merges. Three security reviewers each read everything the sprint merged on one surface, at c678262: CI and the pull request judge; the plugin, its hooks and the local CLI; and the evaluation harness. They ran their reproductions offline, in sandboxes, and wrote the first `docs/security/threat-model.md` from what they read. They found 17 findings: 1 critical, 5 medium, 7 low and 4 hardening.

Eleven of them can be exploited on `main` and are recorded privately until their fixes merge (ADR 12, Disclosure). As a committed pentest report does, this list gives only their id, severity, status and whether they can be exploited:

| Id | Severity | Status | Exploitable |
| --- | --- | --- | --- |
| BENCH-1 | critical | open | true |
| BENCH-2 | medium | open | true |
| CI-1 | medium | open | true |
| CI-2 | medium | open | true |
| PLUGIN-1 | medium | open | true |
| PLUGIN-2 | medium | open | true |
| BENCH-4 | low | open | true |
| CI-3 | low | open | true |
| CI-4 | low | open | true |
| PLUGIN-3 | low | open | true |
| CI-5 | hardening | open | true |

The other six are public. BENCH-5, PLUGIN-6 and CI-6 are hardening (#195). BENCH-3 needs no attacker: it is a measurement gap, the summary's cost per story, which counts only the writer's first run and so favours `full` in the pilot's main measure (#194). PLUGIN-4 and PLUGIN-5 were marked exploitable in their reports, and the orchestrator published them (#195): PLUGIN-4 works only for the agent under test inside a replica, where the tamper check still records it, and PLUGIN-5's mechanism, that one write switches the local hooks off, is already stated in the plugin's public README. CI-6 is that the repository's private vulnerability reporting is off, so `SECURITY.md`'s first route is not there; turning it on is the maintainer's. S-046's B3 stays open by the maintainer's decision of 2026-12-09, with its fix in #191.

A sprint does not close with an open `high` or `critical` finding unless the maintainer approves carrying it (ADR 12, ADR 10). The maintainer approved carrying BENCH-1 to Sprint 6 on a card on 2026-12-11 ("Llevarlo al Sprint 6"). Its fix is Sprint 6's first story, and the pilot does not start before it merges.

## Retrospective

Roles: one writer thread per story, twelve in all. The orchestrator thread ran the reviews as subagents, merged, committed the 63 strengthen commits, and wrote the status, exception-record, CI, bootstrap and review PRs. From 2026-12-09 19:35 UTC a temporary orchestrator thread ran one round of #169 while the shared container was replaced.

Its own PRs this sprint received 11 blocking findings across 5 PRs:
- #143 (Sprint 4's review and this sprint's planning): 7, six in round 1 and one in the PR body in round 2;
- #148 (S-033's status): 1, a Notes line that misstated round 6;
- #159 (S-035's status): 1, a Notes line that left out the merge of `main`;
- #161 (X-009's record): 1, in a recheck, a stale "still held" line;
- #177 (X-013's record): 1, an id left as X-011 after the rename;
- none on #146, #154, #158, #163, #165, #168, #171, #172, #175, #183, #184, #185, #186, #187 and #188.

What worked:

1. **Hardening the oracle from the maintainer's proposal.** The maintainer asked on 2026-12-09 for the locked tests to run isolated and for an OS-level lock. A probe on GitHub's runner settled the design in one day (namespaces with `unshare` and `setpriv`, not Docker, whose binds broke S-028's strict overlay), and S-046 and S-047 merged within 15 hours. S-046's first green run judged 2,481 locked tests in isolation.
2. **Security reviews that probe the real tools.** S-046's install step was attacked through npm itself: git and tarball specs that run `prepare` despite `--ignore-scripts`, nested shrinkwraps, lockfile keys shaped like paths, and conflict markers that npm's parser merges. The blockers came with offline reproductions against the real npm, and each fix closed the route at the step's input.
3. **Strict tests that send a story back.** 63 strengthen commits with 113 strict files. A committed strict test failed on the head in S-033 and S-045, and in S-046 and S-047 failing drafts went to the writer first, so the code was fixed before the merge.
4. **A second-model review on every high story.** It found blockers on three of the four. On S-046 it ran nine rounds and fuzzed npm's own parsers (60,000 specs in round 4); in round 8 it found, as the other two reviews did, that round 7's fix did not hold.
5. **Usage for every story.** All twelve writer threads have session lines, so `spl report` shows tokens and cost for the whole sprint.
6. **One push per round.** After the maintainer's rule of 2026-12-09 22:47 UTC (one push per review round with all its fixes, no PR body edits while CI runs, strict files on a side branch), the three stories still open (S-031, S-046 and S-047) each merged on the first CI run of its last head. S-031 and S-047 still pushed twice in one round, to merge `main` after S-046 merged. 93 of the 98 runs cancelled on 2026-12-09 were created before the rule.

What did not:

1. **S-045 took 18 rounds of each review.** A rules-and-report story about the pentest grew a Markdown reader (to keep secrets out of a committed report), and each round found another rendering of hidden content: comments, processing instructions, HTML blocks, `alt` text, tables. In each of rounds 7, 8 and 14 to 18, at least one blocker was a regression in a fix prototype the orchestrator gave the writer; the rest were older renderings found late. The code reached 600 lines with round 7's fixes and stayed there. Round 19 was cut off by the usage limit, and the maintainer merged it on a card. *Proposal:* when a story's acceptance criteria need a parser of a rich format, split the parser into its own story at refinement, or narrow the criterion to what a stock tool can check.
2. **Reviewer experiments destroyed the shared container.** Twice: a `kill -KILL -1` as root with a stubbed `unshare` killed every process, and about 19:35 UTC on 2026-12-09 `/usr`, `/bin`, `/etc` and `/lib64` were deleted while four reviewers ran, most likely by an `rm -rf` of a folder that still held bind mounts. *Adopted:* each new container is hardened first (`/usr`, `/etc` and `/opt` become read-only binds), root experiments run only through a sandbox command with its own mount and PID namespaces, every reviewer brief carries safety rules (no `kill -1`, `findmnt` before `rm -r`, guarded variables, at most about four reviewers at once), and reviewers copy their reports to the project's files as they go.
3. **Fixes that broke what `main` allowed.** S-047's round 6 fixes caused two blockers in round 7 that were regressions against `main`, and a regular expression in the orchestrator's own fix list was quadratic (more than 120 s on 1 MB of `\`). *Restated:* every new regular expression is timed on a 1 MB worst case before it is pushed, a rule first adopted after S-045's rounds 7 and 8 and broken again here; S-047's round 8 compared the hook's verdicts with `main`'s.
4. **A change to what the base runs.** S-046's job runs the base's script, so its own PR could not pass until `main` had that script. Nine rounds ran on a red CI, and the bootstrap PR (#185) had to be planned during the review. *Proposal:* when a story changes what CI runs from the base, its refinement plans the bootstrap PR.
5. **Two branches took the same record number.** S-046's branch and S-031's record PR both used X-011, and `spl validate` failed after the rename (#177). *Adopted:* before taking a number, check `main` and every open branch, and say which number is taken.
6. **Stories pulled in without a planning change.** S-046 and S-047 reached `main` only with their own PRs, and this file's front matter never listed them. *Proposal:* a story pulled in mid-sprint gets a one-line planning PR, as S-039 did in Sprint 4.
7. **A known finding left open at the merge.** S-046 merged with B3, its security review's round 3 finding, kept as a known limit by the maintainer's decision. Its follow-up issue was opened only at this review (#191).
8. **Review log gaps.** The log has no row for S-047's clean round 1, S-046's security round 4 or S-047's security round 3, nor merge rows for #112, #166 and #176, and #161's recheck blocker is only in its report. The two security rounds were running when the container was lost; S-047's clean round 1 row was never written. *Proposal:* the orchestrator writes each row as the report arrives, and checks a status PR's Notes against the log.

Incidents (details in the review log and the project's notes):

1. **Usage limit.** At about 16:45 UTC on 2026-12-06 the account's weekly limit stopped S-045's round 19, and no work was done until 09:25 UTC on 2026-12-09.
2. **The shared container was lost.** See What did not, item 2. Orchestration moved to a temporary thread, and the container was replaced at about 20:15 UTC on 2026-12-09.
3. **Three VM reboots.** At about 22:45 and 23:35 UTC on 2026-12-09 (the second with six reviewers running) and 00:34 UTC on 2026-12-10 (with none). The cause is not known. Agents were resumed, and since then the hardening and `uptime` are checked before reviewers start.
4. **Time limits in CI.** Under full-suite load, a 10 s strict test ran 11.3 s, and the `check` job hit its 10-minute limit (#158), then the locked tests their 15-minute head step (#184).
5. **Credential-shaped test keys.** #160's `spl-security` failed on fake keys in S-038's tests, so the branch was rebuilt without them as #164 (the maintainer's card of 2026-12-06).
6. **The ledger's union merge.** GitHub showed #164 as conflicting because it ignores `.gitattributes` `merge=union`; merging `main` locally fixed it.
7. **Cancelled runs.** Pushes and label, milestone and body edits cancelled running CI: 79 runs on 2026-12-05, 25 on 2026-12-06, 98 on 2026-12-09 and 16 on 2026-12-10, and `main`'s push runs for 1bccd5e, ff474d5, 0847f85, 91f489d, 557a0d5 and c731e22 (#155). Each red `spl-verdict` from a cancelled run was replaced by a newer run, which was the one checked.
8. **Flaky timing tests.** S-045's pentest timing tests and S-038's proxy start failed under load in some local runs.
9. **A broad `pkill`.** One second-model reviewer of #181 killed its own crashed script by pattern, against the brief.

Follow-ups:

- #189 (S-031), #190 (S-036), #191 (S-046, B3 first), #192 (S-047) and #193 (S-019's remaining scope after S-047; #39 was closed by #181's merge).
- #194 and #195: the sprint security review's public findings. Its private findings are tracked privately until fixed.
- #131: a person builds and runs the image once on a host with a Docker daemon, now with S-038's proxy and S-034's scorer, before the first real replica.
- #182 (S-034), #170 (S-025), #147 (S-033), #155 (cancelled push runs).
- #33: protecting `main` is the maintainer's to set. So is turning on private vulnerability reporting (#195).
- The pilot: the benchmark, the preregistration and the maintainer's API key.
