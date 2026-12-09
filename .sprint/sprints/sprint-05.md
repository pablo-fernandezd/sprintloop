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
