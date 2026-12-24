---
id: sprint-07
dates: { start: 2026-12-22, end: 2027-01-08 }
goal: "The debt that Sprints 4 to 6 left is paid, and reviews get cheaper: the judge asks for the maintainer's label on every change to how the locked tests run, the gates run git and the hooks run Sprintloop without trusting what the checkout provides, a benchmark replica is run, scored and recorded whatever its agent leaves behind, each story says what a person must check, and review rounds have a blocking rule and a cap."
stories: [S-041, S-042, S-044, S-056, S-057, S-058, S-065, S-066, S-067, S-068, S-069, S-070, S-071, S-072, S-073, S-074, S-075, S-076, S-077, S-078, S-079, S-080, S-081, S-082, S-083, S-084, S-085, S-086, S-087, S-088, S-089, S-090, S-091]
---

## Planning

Held 2026-12-21, while Sprint 6's last story (S-063, #255) was in review. The maintainer chose the goal on a decision card in the project's orchestrator thread at 23:34 UTC ("Seguridad, deuda y arnés": the low and hardening security findings, the follow-ups that review rounds left open, the backlog stories, and the harness fixes that need no paid run). There is no limit on parallel writers in this sprint (the maintainer, 2026-12-21 23:15 UTC), so every story whose dependencies have merged starts at once.

The stories that pass the Definition of Ready today are `refined`. The others fail it only on a story planned in this sprint or on S-063, stay in `backlog`, and are moved to `refined` when what they wait for has merged.

| Story | What | Risk | Starts | Issue |
| --- | --- | --- | --- | --- |
| S-065 | The judge's label for every change to how the locked tests run | high | at once | #261 |
| S-066 | The judge's notice names every refused lock entry and every change to the pilot's files | medium | at once | #262 |
| S-067 | One merge check for every CI job, and main keeps its own runs | high | at once | #263 |
| S-068 | Judge by the base branch's current rules; a label to change an approved exception | high | after S-066 | #264 |
| S-069 | Printed names and ids hold no hidden characters or workflow commands | medium | at once | #265 |
| S-070 | The gates run git without anything the checkout provides | high | at once | #266 |
| S-071 | `spl move` merges a story only when its risk level's extra reviews are attested | low | at once | #267 |
| S-072 | `spl move` writes only inside the folder it checked | medium | at once | #268 |
| S-073 | `spl report` says no data, and names every file it could not read | low | at once | #269 |
| S-074 | The hook launcher accepts a user's private group, and says when it falls back | medium | after S-063 | #270 |
| S-075 | The hook launcher checks the whole path to the program it runs | medium | after S-074 | #271 |
| S-076 | Ledger reads are bounded and its writes stay inside the project | medium | after S-063 | #272 |
| S-077 | The oracle hook's restore and clean commands touch only the files it lists | high | after S-063 | #273 |
| S-078 | The oracle hook judges the path a command really reaches | high | after S-077 | #274 |
| S-079 | A replica's run goes on whatever the agent leaves in its workspace | medium | at once | #275 |
| S-080 | Each run's records stay within fixed bounds | medium | at once | #276 |
| S-081 | The summary checks every run's model and prints plain text | medium | at once | #277 |
| S-082 | The scoring container scores a story as the host does | high | at once | #278 |
| S-083 | The model API proxy sets its own content type and pins what it refuses | high | at once | #279 |
| S-084 | A pull request's code runs in review only without credentials and network | medium | at once | #281 |
| S-085 | The Stop hook judges the project at the top of the checkout too | medium | after S-063 | #282 |
| S-086 | The hooks read all of their input, however long it is and however slowly it comes | medium | at once | #316 |
| S-087 | A pull request is judged by what its merge changes on the base branch | high | after S-068 | #319 |
| S-088 | Every message in one safe form, and one line for an unexpected error | medium | after S-069 | #320 |
| S-089 | Load only what a command needs, so that spl and the suite start faster | medium | after S-086 and S-088 | #325 |
| S-090 | Judge a pull request by each way in which git can merge it | high | after S-087 | #340 |
| S-091 | The Stop hook runs a checkout's commands only where the session started or where the person says so | medium | after S-085 | #337 |
| S-041 | Each story says what a person must check, and with what evidence | low | at once | #258 |
| S-044 | The sprint's security review as a skill, an agent and a check | medium | at once | #260 |
| S-057 | The oracle-quality checklist in the plugin's test author | low | at once | #207 |
| S-056 | A blocking rule and a cap on review rounds | medium | after S-041 and S-089 | #206 |
| S-042 | A pull request is validated by hand against its story's human checks | high | after S-041, S-044, S-068, S-087 and S-089 | #259 |
| S-058 | The oracle is reviewed before the implementation starts | medium | after S-056 | #208 |

**Oracle exceptions.** Two stories expect one: S-065 (one line of S-022's locked file) and S-074 (S-061's group-write cases, one of them in its strict file, and two of S-063's). Every other story's writer runs the locked files its Notes name against a prototype first, and stops if one fails. The maintainer approves each exception on a card, on the exact diff, before the writer commits it. Two more came up later: X-020, two cases of S-066 that S-065 needs changed, and X-021, the file modes of one case of S-061 for S-075, in a pull request of its own. On 2026-12-24 the maintainer approved X-022, the names that S-087's locked file expects from the gate that S-065 widens, and X-024, five files of S-053, S-085 and S-086 whose helpers name their own second clones for S-091. X-023, approved the same day, gives S-090's fixtures the label that S-065 asks for. X-025 is the next free record number.

**What changes for the work itself as stories merge:**
- After S-065, a pull request that changes `.github/workflows/` or `action/` needs the `judge-change-approved` label. S-067, S-068, S-056 and S-058 change the `gates` keys of `workflow.yaml` and need it in any case (S-054).
- After S-041, `spl check dor` refuses a story of risk `high` with no human check. The orchestrator adds the checks to every `high` story that has not started, in the status pull request that follows S-041.
- After S-068, a pull request that adds or changes an exception record needs the `exception-approved` label.
- After S-071, moving a `medium` or `high` story to `merged` also needs `--confirm security_review`, and a `high` one `--confirm second_model_review`.
- After S-042, CI holds a pull request whose story has human checks until the maintainer has validated it. ADR 11 point 4 asks for that wait today, without a check. S-042 starts once S-089 has merged, without waiting for S-056 (changed on 2026-12-22), and no other open story has to merge before it: S-065 and S-089 have no human checks, and S-056 and S-058 wait for the maintainer in any case.
- After S-058, a story needs a recorded oracle review before it moves to `in_progress`, so S-058 merges after S-056; a story that is `in_progress` by then is not affected.

Where two open stories share a path, whichever merges second merges `main` into its branch:
- both `workflow.yaml` copies: S-041, S-056, S-058, S-067, S-068, and S-071 (a comment); they stay byte for byte the same file (S-007);
- `src/workflow/`: S-041, S-056 and S-071;
- `src/gates/pr/check.ts`: S-066, S-068, S-087 and S-042, in that order;
- `src/cli/check.ts`: S-044 and S-069; `src/cli/ledger.ts` and, since S-089, `src/cli/commands/ledger.ts`: S-069, S-056 and S-042; `src/ledger/`: S-076, S-056 and S-042;
- `src/cli/hook.ts`: S-076, S-085 and S-091; `src/program.ts`: S-070 and S-089; `src/cli/move.ts`: S-089, S-056 and S-058; `src/report/`: S-073, S-044 and S-042;
- `src/gates/dod/` and `src/hooks/protect-oracle/state.ts`: S-070 and S-077 each limit the folders in which git looks for the repository, and share one helper;
- `plugin/hooks/spl-hook.sh`: S-074, then S-075; `src/hooks/protect-oracle/policy.ts`: S-077, then S-078, then S-091; `plugin/README.md`: S-058, S-074, S-075, S-077, S-084, S-085 and S-091; `plugin/agents/reviewer.md`: S-084, S-056, S-058 and S-091;
- `docs/bench/`: `run.md` S-069, S-079 and S-080, `format.md` S-079, S-080 and S-082, `container.md` S-082 and S-083;
- `docs/security/threat-model.md` and `docs/limitations.md`: most stories with `docs/**`, in different paragraphs; `.sprint/README.md`: S-041, S-042, S-068 and S-070; `tests/unit/program.test.ts`: S-070 and S-089; `tests/unit/cli/`: S-089, S-042, S-056, S-058 and S-091; the rest of `tests/unit/`: different files.

**Not stories, but work in this sprint:**
- **S-064 and the pilot** stay parked since 2026-12-21, until the maintainer says to go on. No agent starts a pilot run, and the maintainer is told before any run and sets its key (E7). The pilot's first stage, the preregistration and E8's refinement wait with it, so the paper moves to Sprint 8 at the earliest; the abstract is due 4 March 2027. The two `high` findings open when Sprint 6 closed are carried here (the maintainer, on a card on 2026-12-22 at 00:43 UTC: "Sí, pasarlos al Sprint 7"; sprint-06.md, Security): the pilot's key is not set, and the pilot does not run, while a `high` finding is open.
- **The sprint's security review** (ADR 12, level 3), at this sprint's review: with S-044's skill if it has merged, by hand otherwise. It also rewrites the threat model's list of residual risks once, for the issues that this sprint closes.
- **No release is planned.** The next minor release needs a pentest first (ADR 12, level 4).

If the sprint runs late, S-058 and S-042 move to Sprint 8 first, then S-075 and S-078.

## Notes

- **Added after planning, 2026-12-22, by the orchestrator:** S-084 (from Sprint 5's security review), S-085 (from the review rounds of #210), S-086 (from the reviews of S-078: the hooks deny a call whose input is long or comes late), S-087 (from the reviews of S-068), S-088 (what S-069 left out), S-089 (from the time that the suite takes on a slow runner, #322), S-090 (from the reviews of S-087) and S-091 (from the sprint's security review).
- **Where the stories come from.** Sprint 6's security review and the maintainer's decision of 2026-12-13 at 23:00 UTC, which left the `low` and hardening findings to this sprint (#247 holds the public ones; the others are recorded privately under ADR 12's Disclosure, and their stories describe behaviour only); the v0.2.0 pentest's `low` findings; and the follow-up issues of Sprints 3 to 6: #54, #56, #58, #81, #98, #99, #102, #103, #104, #116, #118, #122, #131, #147, #155, #157, #170, #173, #174, #182, #189, #190, #192, #193, #195, #215, #219, #220, #221, #224, #227, #229, #243, #244 and #256. Each story's Notes name the items it covers and what it leaves out. An issue is closed when its last item has merged or is recorded as a limit.
- **Settled at refinement by the orchestrator.** The maintainer can change any of these before the story's spec commit: the story fields `human_checks`, `evidence` and `touches` (S-041); ledger writes through a `.sprint` link are refused (S-076); the launcher prints one line when it falls back to `spl` from `PATH` (S-074); a new `exception-approved` label (S-068); the sprint security review lives in this repository's `.claude/`, not in the plugin (S-044); S-065 names the other Vitest options a pull request changes and does not refuse them.
- **Decided by the maintainer on a card while the story runs:** the exact diff of each oracle exception; the cap on review rounds and the sample of past blockers that calibrates it (S-056).
- **Left out, waiting for a decision or a design:** who set a label, since agents act with the maintainer's token (#58 item 2); model ids in the tracked ledger (#167); a stricter reader of GitHub's Markdown for the pentest report (#162); the approval link of an old exception (#133); `spl-security`'s open items (#151 to #153); limits on the containers' memory, log and `/tmp` (#131, #182); the visible tests under `full` (#122 item 2), before the preregistration; the agent's image (#236); S-019's measurement (#193).
- **Second-model review.** S-042, S-065, S-067, S-068, S-070, S-077, S-078, S-082, S-083 and S-087 are risk `high`, so each gets a second-model review as well as the clean and security reviews. The pull request names each reviewer by role, never by model.
- **Still open with the maintainer:** protecting `main` (#33), private vulnerability reporting (#195), Sprint 5's leftover branches, the benchmark repository's default branch, and the OSF account and the preregistration's authors (E7).
- **Issues.** The new ones were created by hand with the `spl:id` marker, in the format `spl sync push` writes plus a "Generated by" footer, on milestone "Sprint 7", and #206 to #208 were updated. `spl sync` cannot run from these sessions (#74).
