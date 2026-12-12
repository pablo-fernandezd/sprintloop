---
name: plan-sprint
description: Plan the next Sprintloop sprint. Picks refined stories that pass the Definition of Ready and fit the capacity, and writes the sprint file with its goal.
argument-hint: <sprint number>
disallowed-tools: WebSearch WebFetch
disable-model-invocation: true
---

Plan sprint $0.

## Steps

1. Run `spl validate`. If it fails, show the problems and stop. `spl` is the Sprintloop CLI and must be on PATH; if it is not, stop and say so.
2. Read `.sprint/ROADMAP.md`, the epics, the previous sprint file and its retrospective in `.sprint/sprints/`, and summarise each and the capacity of the previous sprints. Read them yourself with Read, or with Bash (this session has no Grep or Glob tool). If you prefer, you may instead hand the reading to the `sprintloop:explorer` agent, which answers with the summary: that option helps when there are many files to go through or a long ledger. WebSearch and WebFetch are off while this skill runs.
3. List the candidate stories: `refined` (or `backlog` ones worth refining first), each with `spl check dor <id>` and its dependencies.
4. Propose a sprint goal and the stories that serve it, dependencies first, within the capacity of the previous sprints. Ask the maintainer to confirm.
5. Write `.sprint/sprints/sprint-$0.md` (two digits, as the existing files) with the goal, the stories and the capacity, and set each story's `sprint` field. Commit them with `chore: plan sprint $0`.

## Stop when

- `spl validate` fails.
- No story passes the Definition of Ready: propose `/sprintloop:refine` for the best candidates instead.
- The maintainer has confirmed the plan and the sprint file is committed.

## Output

```
Sprint: $0
Goal: <one sentence>
Stories:
- S-NNN <title> (risk, depends on)
Not ready: S-NNN <missing item> (or "none")
```
