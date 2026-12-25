---
id: sprint-07
dates: { start: 2026-12-22, end: 2027-01-08 }
goal: "The debt that Sprints 4 to 6 left is paid, and reviews get cheaper: the judge asks for the maintainer's label on every change to how the locked tests run, the gates run git and the hooks run Sprintloop without trusting what the checkout provides, a benchmark replica is run, scored and recorded whatever its agent leaves behind, each story says what a person must check, and review rounds have a blocking rule and a cap."
stories: [S-041, S-042, S-044, S-056, S-057, S-058, S-065, S-066, S-067, S-068, S-069, S-070, S-071, S-072, S-073, S-074, S-075, S-076, S-077, S-078, S-079, S-080, S-081, S-082, S-083, S-084, S-085, S-086, S-087, S-088, S-089, S-090, S-091]
security_review:
  range: ecb6e55..dbbed61
  findings:
    - id: F7-1
      severity: medium
      status: fixed
      exploitable: true
      fixed_in: https://github.com/pablo-fernandezd/sprintloop/pull/338
      fixed_sprint: 7
    - id: F7-2
      severity: medium
      status: open
      exploitable: true
    - id: F7-3
      severity: low
      status: open
      exploitable: true
    - id: F7-4
      severity: low
      status: fixed
      exploitable: true
      fixed_in: https://github.com/pablo-fernandezd/sprintloop/pull/338
      fixed_sprint: 7
    - id: F7-5
      severity: low
      status: open
      exploitable: true
    - id: F7-6
      severity: low
      status: open
      exploitable: true
    - id: F7-7
      severity: low
      status: open
      exploitable: true
    - id: F7-8
      severity: low
      status: open
      exploitable: true
    - id: F7-9
      severity: low
      status: open
      exploitable: true
    - id: F7-10
      severity: low
      status: open
      exploitable: true
    - id: F7-11
      severity: low
      status: open
      exploitable: true
    - id: F7-12
      severity: low
      status: open
      exploitable: true
    - id: F7-13
      severity: low
      status: open
      exploitable: true
    - id: F7-14
      severity: hardening
      status: open
      exploitable: false
      title: "Messages let through some characters that show nothing"
      surface: plugin
      issue: 350
    - id: F7-15
      severity: hardening
      status: open
      exploitable: false
      title: "A .sprint/stories that cannot be followed counts as no story in progress"
      surface: plugin
      issue: 351
    - id: F7-16
      severity: hardening
      status: open
      exploitable: false
      title: "An empty dist/cli.js makes every hook allow"
      surface: plugin
      issue: 352
    - id: F7-17
      severity: hardening
      status: open
      exploitable: false
      title: "spl report runs git with the settings of the checkout"
      surface: plugin
      issue: 353
    - id: F7-18
      severity: hardening
      status: open
      exploitable: false
      title: "The reviewer agents are not told that what they read is data"
      surface: plugin
      issue: 354
    - id: F7-19
      severity: hardening
      status: open
      exploitable: false
      title: "spl bench score checks the place of a replica against workspace/ only"
      surface: harness
      issue: 355
    - id: F7-20
      severity: hardening
      status: open
      exploitable: false
      title: "The model API proxy lists what it refuses, and passes the headers of the account back"
      surface: harness
      issue: 356
    - id: F7-21
      severity: hardening
      status: open
      exploitable: false
      title: "No gate names a change to what the judge is built from"
      surface: ci
      issue: 357
    - id: F7-22
      severity: hardening
      status: fixed
      exploitable: false
      fixed_in: https://github.com/pablo-fernandezd/sprintloop/pull/358
      fixed_sprint: 7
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

## Review

Held 2026-12-25, after S-042 (#336) merged. The sprint was planned for 2026-12-22 to 2027-01-08 and was built from 2026-12-22, when its planning (#280) had merged, to 2026-12-24; the last merge was on 2026-12-25 at 02:01 UTC. The maintainer had asked for the most work in parallel ("pon el horno a maxima potencia", 2026-12-21 23:15 UTC). 27 stories merged on 2026-12-22 between 01:37 and 16:55 UTC. The other six waited for decision cards of 2026-12-22, which the maintainer answered on 2026-12-24 at 11:10 UTC, or for a story that did. Five merged that day, and S-042 after a card of its own, because it changes what the maintainer has to do before a merge.

All 33 stories merged: the 25 of the planning and the eight added after it. S-064, carried from Sprint 6, stays parked with the pilot (#254). Each part of the goal, and the stories that merged for it:
- **The judge asks for the maintainer's label on every change to how the locked tests run.** S-065 (#296): a change to a file under `.github/workflows/` or `action/`, or to a checkout attribute of a file that the locked run reads, fails without `judge-change-approved`, and the gate names each option of the test runner's configuration that differs. S-066 (#286): the notice names every lock entry that the install refuses and every change to the pilot's files. S-068 (#313): a pull request is judged by the strictest of its own base's rules and the base branch's current ones, and an exception record needs its own label. S-087 (#324) and S-090 (#341): the gates judge what git's merges of the pull request would change on the base branch, and not only its diff. S-067 (#290): one check, `spl-verdict`, says whether every job passed.
- **The gates run git and the hooks run Sprintloop without trusting what the checkout provides.** S-070 (#304): the local gates' git runs no program that the checkout's settings name, and a default branch that cannot be read fails closed. S-074 (#307) and S-075 (#311): the launcher accepts a user's private group and checks the whole path to the `spl` it runs. S-077 (#298) and S-078 (#314): the oracle hook's restore commands touch only the files it lists, and the hook judges the path that a command really reaches. S-085 (#291) and S-091 (#338): the Stop hook judges the project at the top of the checkout too, and runs the commands only of the checkout where the session started, of another checkout of the same repository, or of one that the person names. S-086 (#318) and S-089 (#328): the hooks read all of their input and load only what they need, and the three hooks that can block do so when a module is missing. S-072 (#287) and S-076 (#305): `spl move` and the ledger write only inside the project.
- **A benchmark replica is run, scored and recorded whatever its agent leaves behind.** S-079 (#299), S-080 (#303), S-081 (#293), S-082 (#297) and S-083 (#292). Tested with stub agents and offline; the pilot has not run.
- **Each story says what a person must check.** S-041 (#294): `human_checks` and `evidence` in the story; the Definition of Ready asks for `human_checks` at risk `high` and for what the workflow lists under `touches`. S-042 (#336): from its merge on, CI holds a pull request of such a story until the boxes are ticked, the links are there and `human-validated` is set. It cannot see who did it.
- **Review rounds have a blocking rule and a cap.** S-056 (#335): a finding blocks only when it falls in one of the rule's classes (ADR 13), rounds are recorded in the ledger, and when round 3 or a later one still blocks, `spl move` stops the rework and a person decides. S-058 (#343): a story's acceptance tests are reviewed before its code (ADR 14).
- **The rest of the debt.** S-044 (#289), the sprint's security review as a skill, an agent and a check, first used at this review; S-057 (#288), the oracle checklist in the plugin's test author; S-069 (#300) and S-088 (#323), printed text in one safe form; S-071 (#306), the reviews that a risk level adds are attested before `merged`; S-073 (#302), `no data` in the report; S-084 (#301), a pull request's code runs in review only without credentials and network.

**Usage.** `spl report sprint-07` shows one session per story, 33 in all: about 635 million tokens, 94% of them cache reads. The 25 stories written in threads cost about 187 USD at API list prices; the eight written by local agents have tokens and no cost. S-065 cost the most (18.80 USD), and S-042 used the most tokens (55 million). The gate failures are 14 real `dod_local` failures in eleven stories, when their writers tried to move them to `verified`, and one move without its `--confirm` (S-091). These are the writers only: the reviewers, the security review and the orchestrator are not counted. The report's "Review rounds" column counts status moves in each story file, so it differs from the table below.

| Story | PR | Risk | Clean rounds | Security rounds | Second-model rounds | Mutants (round 1) | Strengthen commits on `main` (strict files) | Code lines |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S-041 | #294 | low | 2 | - | - | 24; 3 that break a criterion survived | 1 (1) | 133 |
| S-042 | #336 | high | 3 (rounds 1, 2 and 3 blocked; round 3 before the push) | 3 (rounds 1, 2 and 3 blocked) | 1 | not counted | 5 (7) | 489 |
| S-044 | #289 | medium | 2 | 1 (round 1 blocked) | - | 34; 6 that break a criterion survived | 1 (1) | 494 |
| S-056 | #335 (first opened as #334) | medium | 2 (round 1 blocked; round 1 on #334, round 2 on #335) | 2 | - | not counted (security: 6) | 1 (2) | 287 |
| S-057 | #288 | low | 2 | - | - | 33; 7 that ask for part of a list survived | 1 (1) | 23 |
| S-058 | #343 | medium | 2 (round 1 blocked; local, before the pull request) | 2 (local, before the pull request) | - | 35 wrong implementations in the oracle review; the locked file stopped 21 (security: 3 of AC1 survived) | 2 (2) | 172 |
| S-065 | #296 | high | 2 (round 1 blocked; round 4 on a local head) | 4 (rounds 1 and 2 blocked) | 1 | not counted | 4 (5) | 200 |
| S-066 | #286 | medium | 3 (rounds 1 and 2 blocked) | 1 (round 1 blocked) | - | not counted | 1 (1) | 343 |
| S-067 | #290 | high | 2 | 1 | 1 | 58; 8 that break a criterion survived (security: 16) | 1 (2) | 52 |
| S-068 | #313 | high | 2 (round 1 blocked) | 2 (round 1 blocked) | 1 (round 1 blocked) | not counted | 1 (3) | 226 |
| S-069 | #300 | medium | 3 (rounds 1 and 2 blocked) | 1 (round 1 blocked) | - | not counted | 2 (2) | 86 |
| S-070 | #304 | high | 1 (round 1 blocked) | 3 (round 1 blocked) | 1 (round 1 blocked) | not counted (round 2: 3 that break AC2 survived) | 2 (4) | 384 |
| S-071 | #306 | low | 2 | - | - | not counted; 2 that only a unit test stopped | 1 (1) | 121 |
| S-072 | #287 | medium | 4 (rounds 1, 2 and 3 blocked) | 1 (round 1 blocked) | - | 24; none breaks a criterion | 3 (3) | 182 |
| S-073 | #302 | low | 2 | - | - | 27; 25 killed, the other 2 break no criterion | 0 (0) | 83 |
| S-074 | #307 | medium | 2 (round 1 blocked) | 2 (rounds 1 and 2 blocked) | - | not counted (round 3: 10, 9 killed) | 2 (3) | 195 |
| S-075 | #311 | medium | 2 (round 1 blocked) | 2 | - | not counted | 1 (2) | 276 |
| S-076 | #305 | medium | 2 (rounds 1 and 2 blocked; both on the docs) | 1 | - | not counted | 1 (1) | 93 |
| S-077 | #298 | high | 2 (round 1 blocked) | 3 (rounds 1 and 2 blocked) | 1 (round 1 blocked) | not counted (round 2: 13, 2 that break a criterion survived; round 3: 6, 1 survived) | 3 (4) | 172 |
| S-078 | #314 | high | 3 (rounds 1 and 2 blocked) | 3 (rounds 1 and 2 blocked) | 1 (round 1 blocked) | not counted | 3 (5) | 217 |
| S-079 | #299 | medium | 4 (rounds 1 and 3 blocked) | 3 (round 1 blocked) | - | not counted | 4 (5) | 368 |
| S-080 | #303 | medium | 2 | 1 (round 1 blocked) | - | not counted (round 2: 7, 5 killed) | 0 (0) | 74 |
| S-081 | #293 | medium | 2 (rounds 1 and 2 blocked; round 2 on the PR body only) | 1 (round 1 blocked) | - | not counted | 1 (2) | 177 |
| S-082 | #297 | high | 2 (round 1 blocked) | 3 (rounds 1 and 2 blocked) | 1 | not counted | 0 (0) | 256 |
| S-083 | #292 | high | 2 | 1 | 1 | not counted | 1 (1) | 31 |
| S-084 | #301 | medium | 2 (round 1 blocked) | 2 (rounds 1 and 2 blocked) | - | 28 text mutants; 16 that break a criterion survived | 1 (1) | 53 |
| S-085 | #291 | medium | 2 (rounds 1 and 2 blocked; round 2 on the PR body only) | 1 (round 1 blocked) | - | not counted | 1 (2) | 154 |
| S-086 | #318 | medium | 2 | 2 (round 1 blocked) | - | not counted | 1 (1) | 180 |
| S-087 | #324 | high | 2 (rounds 1 and 2 blocked) | 2 (rounds 1 and 2 blocked) | 1 | not counted | 1 (2) | 341 |
| S-088 | #323 | medium | 2 (round 1 blocked) | 2 (round 1 blocked) | - | not counted | 1 (3) | 301 |
| S-089 | #328 | medium | 2 | 2 | - | not counted | 1 (2) | 449 |
| S-090 | #341 | high | 3 (local, before the pull request) | 3 (round 1 blocked; local, before the pull request) | 1 (local, before the pull request) | 48 runs; 6 survived the locked file | 2 (3) | 273 |
| S-091 | #338 | medium | 3 (rounds 0 and 1 blocked; round 0, on the prototype before the spec commit, to round 2: local, before the pull request) | 3 (round 0 blocked; the same) | - | not counted | 1 (2) | 295 |

A narrow round by one reviewer that covers both reports counts under clean and under security. The narrow reviews of the last commits of S-042 and S-058, on 2026-12-24, are not counted. Mutants are the clean reviewer's round 1 set unless the cell says otherwise; "not counted" means that neither the review log nor the story gives a total. Code lines are counted under ADR 0009 at each merged head. In all: 84 rounds (75 clean, 35 of them blocked; 58 security, 31 blocked; 11 second-model, 4 blocked), 51 strengthen commits with 74 strict files, and 7,180 lines of code, with a median of 195 and at most 494 (S-044). 26 of the 33 stories had a blocking round; S-041, S-057, S-067, S-071, S-073, S-083 and S-089 had none.

Approved exceptions (ADR 0010), each on its own card, for its exact patch:
- X-018, S-065: one line of S-022's file, where the fixture gets the label `judge-change-approved` (dee0a8c; 2026-12-22 00:43 UTC). Record #295.
- X-019, S-074: a stub `getent` in two files of S-061 and one of S-063 (027e230; 2026-12-22 00:43 UTC). Record #295.
- X-020, S-065: two cases of S-066's file get the label, and one its new expected text (1a11cb4; 2026-12-22 17:34 UTC). Record #331.
- X-021, S-075: the file mode of two files in one case of S-061's file (3976095; 2026-12-22 17:33 UTC). Record #331, change #332.
- X-022, S-065: S-087's file expects the names that the wider gate gives (1f3ad59; 2026-12-24 11:10 UTC). Record #339.
- X-023, S-090: its own file gets the label and the changed files in its lists (4ce70c0; 2026-12-24 11:10 UTC). Record #342.
- X-024, S-091: the helpers of five files of S-053, S-085 and S-086 name their own second clones (69b6b62; 2026-12-24 11:10 UTC). Record #339.

A first card numbered X-020, for S-077, was withdrawn on 2026-12-22 because the code could meet the test as it was. The maintainer also approved the exact change of what the judge trusts for S-067, S-056 and S-058 and for S-068's text (#333). X-025 is the next free number.

Also merged:
- #280: this sprint's planning; #285: Sprint 6's review;
- #295, #331 and #339: the records of exceptions; #332: X-021's change;
- the status PRs #308, #309, #310, #312, #317, #321, #326, #329, #330 and #342, which also added S-086 to S-090 (#339 added S-091);
- #333: the text of `gates.ci_gates` for S-068;
- #284 and #315: four unit tests that depended on the machine; #322: longer CI time limits.

#334 (S-056's first PR) was closed for #335 (What did not, item 3), and #327 was a scratch PR that measured how GitHub makes a merge.

Gates as actually applied:

| Gate | Sprint 7 reality |
| --- | --- |
| `ci_gates` | `main` still has no branch protection (#33). Before each merge the orchestrator checked that the newest run of each of the five jobs on the head was a success. At every merged head it was. Failed jobs were run again once in #297 and #318. 241 runs were cancelled, 211 of them on 2026-12-22, by pushes and by label and body edits. |
| `oracle_locked`, `dod_local` | Every spec commit holds only locked files. 51 strengthen commits, all with ADR 0008's subject. Seven approved exceptions, and CI's list of changed locked files named exactly their files. |
| `oracle_review` | New with S-058. No story has moved to `in_progress` since it merged. S-058's own spec commit was reviewed after its code, and the ledger has the record. |
| `clean_context_review` | Done on every pull request of this sprint, the records and status PRs included. The last pushes of #295, #305, #326 and #339, which corrected what the reviewer had named, had no review of their own. |
| `risk.medium.extra`, `risk.high.extra` | Every medium and high story had a security review, and every high one a second-model review. |
| `human_approval` | Merges were delegated to the orchestrator, and the maintainer gave that permission again on 2026-12-24 at 11:15 UTC. S-042 waited for the maintainer's own answer, given on a card on 2026-12-25 at 02:01 UTC ("Sí, fusionar ya"). On cards the maintainer chose the sprint's goal, approved the seven exceptions and the four changes of what the judge trusts, set the cap at three rounds, and settled the sample of past blockers that calibrates the rule (S-056). |
| Human checks | Open, and the maintainer's to do (ADR 11): S-042 (two), S-056, S-058, S-068, S-078, S-087, S-090 and S-091. These pull requests merged before S-042's gate existed, and without the wait that ADR 11, point 4, asks for. |

**Security review of the sprint (ADR 12, level 3).** The third one, and the first with S-044's skill and check. Three reviewers read everything merged in the range of the front matter, one part each: CI and the judge, the plugin with its hooks and the local CLI, and the evaluation harness. It was read early: the plugin and the harness on `main` on 2026-12-22, CI and the judge on 2026-12-23 on a local tree that already held most of the stories still waiting to merge. A last pass on 2026-12-24 read what had changed since. They found 22 findings: none of them critical or high, 2 medium, 11 low and 9 hardening. Three are fixed: F7-1 and F7-4 by S-091 (#338), and F7-22, three texts that said more than the code does, in the pull request of this review. The last pass found four more small points on branches, which were corrected before those branches were pushed. The eight open hardening findings are public issues, and the front matter names them; the other eleven are recorded privately until their fixes merge, as ADR 12 asks. `docs/security/threat-model.md` now describes `main` at the sprint's end, and the residual risks that this sprint closed are out of its lists.

Sprint 6's CI-1 and CI-2, both `high`, stay open, and so do its BENCH-1 and BENCH-2 (`medium`). The maintainer approved carrying them to Sprint 8 on a card (2026-12-25 02:01 UTC, "Sí, pasarlos al Sprint 8"). The pilot's key is not set, and the pilot does not run, while a `high` finding is open.

## Retrospective

Roles: a writer thread for each of 25 stories, 21 of them started on the first night, and a local writer agent for each of the other eight (S-042, S-058, S-086 to S-091); one orchestrator thread that ran the reviews as subagents, committed the strict tests, merged, and wrote the planning, record and status PRs.

Sprint 6's proposals:
- applied: a goal that names no paid run; one script for strict commits; a clean-context review of every pull request; a narrow round after a push that changes code; npm offline in reviews; the usage lines in each status PR; a row of the review log for each report and merge as it arrives.
- not applied: a criterion that needs a parser goes to its own story or is narrowed (S-042, below); a source for each claim in the orchestrator's own PRs, which reviewers still had to correct.
- not checked: whether the stories about folders that a hook trusts (S-074, S-075, S-085 and S-091) listed at refinement who can write each folder on the way.

What worked:

1. **27 stories in 15 hours and 18 minutes,** from the first story merge to the last of 2026-12-22, with a median of 180 lines, and every one with the reviews that its risk asks for.
2. **The stories that waited were joined before they merged.** The orchestrator joined the six open stories and S-068's text (#333) in a local tree and ran the whole suite there (505 files, 6,988 tests). Once the cards were answered, five pull requests merged within 75 seconds, and the three conflicts of the last stories, in the sprint file and the threat model, were solved as rehearsed.
3. **Reviews before the pull request.** S-058, S-090 and S-091 had their rounds on local branches, so that each needed one push and one CI run.
4. **A prototype before the spec commit.** Stories that touch other stories' locked files ran those files against a prototype first, so X-018, X-019 and X-024 were asked for as exact patches before the code was reviewed. X-020 to X-022 came up later, when other stories had merged.
5. **The security review read early.** Its four last findings were corrected before they reached `main`.

What did not:

1. **Six stories could not merge for 37 to 41 hours.** The cards posted from 17:53 UTC on 2026-12-22 on were answered on 2026-12-24 at 11:10 UTC. No CI run was created on 2026-12-23, and only S-042, S-058 and S-091 went on, on local branches. S-042 then waited 11 hours more for its own card. *Proposal:* the oracle exceptions that a sprint needs are asked for together and early: a story that changes how the judge works runs every locked file against its prototype before anything else, and its card goes out that day.
2. **Changing the judge broke tests written while it changed.** S-065 needed three exceptions, two of them for tests of stories that merged after its own spec commit, and S-090 one for the same reason. *Proposal:* stories that change what the judge asks for are planned first and merge before other stories of the judge write their tests.
3. **A branch had to be rebuilt as a new pull request.** #334 had merged `main` once before and once after an approved change of a locked file, and the oracle gate read the first merge as the branch's own change. *Adopted:* a branch merges `main` once, late. One of the follow-up issues below asks for the gate to know such a merge.
4. **S-042 took its three rounds, all blocked, on how to read Markdown.** Each found another way in which the page and the gate can differ. Sprint 5 and Sprint 6 had proposed to keep such readers out of a story, and refinement let it pass again. *Proposal:* `spl check dor` cannot see this, so the oracle review (S-058) asks it of each criterion: does it need to read a rich format, and which stock tool reads it?
5. **211 cancelled CI runs on 2026-12-22.** A pull request gets its labels after it is opened, and each label, body edit and push starts CI again. *Proposal:* a story for Sprint 8 that starts CI on a label only when a gate reads that label, which changes the workflow and needs the maintainer's card.
6. **CI takes 15 to 34 minutes, with a median of 22.** Two suite jobs reached their time limit on a slow runner and #322 raised the limits. `spl move ... verified` reached the gate's own 30 minutes for S-042, S-079 and S-082 on a busy machine. S-089 made the commands start faster. *Proposal:* split the suite over parallel jobs, in the same story.
7. **Findings about words.** Many blocking findings were sentences of the docs or of a pull request's body that said more than the code does. *Proposal:* S-056's rule already sorts them; the next review counts them apart.
8. **One review ran for an hour and 44 minutes** on 2026-12-24 and held the last merges up. *Adopted:* reviewers' briefs give a time box.

Incidents (details in the review log):

1. **Reboots.** A reviewers' machine on 2026-12-22 at 01:09 UTC, with three reviews started again, and the orchestrator's on 2026-12-23 at 02:01 UTC, 2026-12-24 at 11:10 UTC and 2026-12-25 at 02:01 UTC. No pushed work was lost.
2. **The runner's git.** S-070's and S-077's tests passed with git 2.43 and failed in CI with 2.56, whose messages differ. Both were fixed in the code, and reviewers now run those files with both versions.
3. **Tests that depended on the machine:** two with deadlines (#284) and two more (#315). Their assertions hold; the tests changed.
4. **Ledger conflicts.** GitHub does not use the repository's `merge=union` for the ledger, so four story branches conflicted with `main`. The orchestrator now merges `main` locally with a script.

Follow-ups:

- The security review's open findings come first in Sprint 8.
- #344 to #349: what this sprint's reviews left for later, by area.
- Closed with this review, because their last item merged or is recorded as a limit: #54, #56, #81, #98, #99, #102, #103, #147, #155, #157, #173, #174, #189, #190, #192, #215, #219, #243 and #244. The other follow-up issues of Sprints 3 to 6 stay open, each with a comment that says what is left.
- The maintainer's to set: protection of `main` (#33), and with it merge commits only, since the judge judges those; private vulnerability reporting (#195); the leftover branches, which these sessions cannot delete, `scratch/merge-settings-base` and `scratch/merge-settings-head` of #327 included; `SPRINTLOOP_CHECKOUTS` in environments where a session works in a second clone (S-091).
- S-064 (#254) and the pilot stay parked until the maintainer says so. No key is set, and no agent starts a run.
- E8: the abstract is due 4 March 2027, and the preregistration waits for the pilot's numbers.
