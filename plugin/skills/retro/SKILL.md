---
name: retro
description: Run the retrospective of one Sprintloop sprint. Collects what happened and writes proposed changes to skills, agents, CLAUDE.md or the workflow as proposal files, without applying them.
argument-hint: <sprint number>
allowed-tools: Bash(date -u +.sprint/proposals/%F-SLUG.md) Edit(.sprint/proposals/**)
disallowed-tools: Edit(plugin/**) Edit(CLAUDE.md) WebSearch WebFetch
disable-model-invocation: true
---

Retrospective of sprint $0. Each proposal goes in a new file named like this one, with SLUG replaced by a short kebab-case name:
!`date -u +.sprint/proposals/%F-SLUG.md`

## Steps

1. Read `.sprint/sprints/` for sprint $0, its stories and `.sprint/ledger.jsonl` if it exists, and note the facts and where each comes from. Read them yourself with Read, or with Bash (this session has no Grep or Glob tool). If you prefer, you may instead hand the reading to the `sprintloop:explorer` agent, which answers with the facts and their sources: that option helps when there are many files to go through or a long ledger. Get the stories' pull requests and reviews yourself with `gh`, since the explorer has no shell. WebSearch and WebFetch are off while this skill runs.
2. List what went well, what did not, and the facts behind each: gate failures, review rounds, reviewer-written `-strict` tests (ADR 0008), cost.
3. For each change you would make to a skill or agent (`plugin/`), to `CLAUDE.md`, to `.sprint/workflow.yaml` or to the docs, write one proposal file, named as shown above. Each file holds: the problem with its evidence, the exact change as a diff or the new text, and how to tell whether it worked.
4. Add the retrospective to the sprint file's retrospective section, linking each proposal.

## Stop when

- Every proposal is written. Never edit `CLAUDE.md`, anything under `plugin/`, `.sprint/workflow.yaml` or `docs/adr/` yourself, and never apply a proposal: a maintainer accepts it in its own story or pull request.
- Write nowhere else than `.sprint/proposals/` and the sprint file.
- The sprint has no record to learn from: say so and write no proposal.

## Output

```
Sprint: $0
Went well:
- <fact>
To improve:
- <fact>
Proposals:
- .sprint/proposals/<date>-<slug>.md: <one-line change> (or "none")
```
