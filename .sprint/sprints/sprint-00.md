---
id: sprint-00
dates: { start: 2026-12-02, end: 2026-12-04 }
goal: The repository is ready to be worked on with the Sprintloop method.
stories: [S-001, S-002, S-003]
---

## Goal

Everything later sprints need to follow the method from day one: the backlog and the workflow as files, a TypeScript toolchain with CI, and the working agreements for humans and agents.

## Capacity

Capacity is measured in review throughput, not story points: the human reviewer approves every PR during the MVP. Sprint 0 plans three small, independent PRs.

## Review

Held 2026-12-02. Goal met, with one criterion open: S-001 (#1), S-002 (#2) and S-003 (#3) merged on the first day, each with the `check` job green on its head. S-002 AC2 ("its result is a required status") is not met until `main` requires `check`, which only the owner can set; it stays open as a follow-up.

Gates as actually applied, not as planned:

| Gate | Sprint 0 reality |
| --- | --- |
| `ci_gates` | `check` job only (lint, types, tests). The `spl-gates` Action arrives in S-010. |
| `clean_context_review` | Not done. The reviewer agent arrives in S-012. |
| `human_approval` | Delegated. Pablo asked Claude to merge the three PRs; no human read the diffs before merge. |
| Branch protection | Not set: it needs the repository owner, and cloud sessions cannot change it. |

S-004 and S-005 (Sprint 1) were built ahead of plan while the repository did not exist yet; they are open as #30 and #31.

## Retrospective

Two incidents, both caught before anything reached GitHub.

1. **A tool, not the agent, rewrote the locked oracle.** `biome check --write .` reformatted Markdown and turned the YAML front matter of all 18 stories and of the locked S-004 fixtures into invalid YAML. `spl validate` exposed it. Root cause: Biome 2.6 formats Markdown and YAML. Fixed in #2 (Biome checks code files only).
   *Adopted:* S-008 notes that the hook sees tool calls, not their effects. AC3 catches Bash commands that name a protected path, but a command that rewrites files by itself, as `biome check --write .` did, gets past it, so S-009's check against the spec commit (AC2) remains the backstop.
2. **A parallel branch committed `node_modules` (695 files).** S-003 started from a base without `.gitignore`, which S-002 added in parallel. Spotted from an 80 MB backup bundle and removed by amending before the push.
   The cause was this repository's hand-made initial commit, not anything `spl` does, so no story changes. The PR size gate (S-010) would have blocked it.
   *Proposal, not adopted:* a backlog story for `spl init` to offer a `.gitignore` for dependencies and build output when none exists, with its own Given/When/Then, including the case of an existing `.gitignore`.

Observations, not yet changes (one data point each):

- Stacking S-004 on unmerged Sprint 0 branches worked but needed manual merges of `main` later. Watch whether a limit on unreviewed stories per writer is needed.
- The human preferred to delegate merges once CI was green. `human_approval` may need an explicit per-risk policy in `workflow.yaml`.
- From cloud sessions, GitHub GraphQL (Projects v2), repository creation and branch protection are unavailable, and the owner cannot be asked to review PRs opened under the owner's account. Check during E5 refinement whether GitHub sync can work over REST alone.

No token ledger yet (S-017), so cost is not reported for this sprint.
