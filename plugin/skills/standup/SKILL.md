---
name: standup
description: Report where the current Sprintloop sprint stands. Read-only summary of stories by state, open pull requests, blockers and the next step for each story.
disallowed-tools: Write Edit NotebookEdit Grep Glob WebSearch WebFetch
disable-model-invocation: true
---

Stand-up for the current sprint.

## Steps

1. Run `spl validate` and read the newest file in `.sprint/sprints/`.
2. Use the `sprintloop:explorer` agent to find, for each story of the sprint, its status, its branch and its pull request, if any, and to answer with one line per story. Run `git branch -a`, `git log` and `gh` (if available) here, since the explorer has no shell. Do not search or summarise in this session: Grep, Glob, WebSearch and WebFetch are off while this skill runs.
3. Find the blockers: a failing gate, a dependency not merged, a review waiting, a question to the maintainer.
4. Change nothing: no file edits, no commits, no `spl move`.

`spl` is the Sprintloop CLI and must be on PATH; if it is not, stop and say so.

## Stop when

- Every story of the sprint is in the report.
- `spl validate` fails: report its problems as the first blocker.

## Output

```
Sprint: <n> (<goal>)
- S-NNN <status>: <done since last stand-up> / next: <step>
Blocked:
- S-NNN: <what blocks it and who acts> (or "none")
```
