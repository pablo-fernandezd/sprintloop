---
name: standup
description: Report where the current Sprintloop sprint stands. Read-only summary of stories by state, open pull requests, blockers and the next step for each story.
disallowed-tools: Write Edit NotebookEdit WebSearch WebFetch
disable-model-invocation: true
---

Stand-up for the current sprint.

## Steps

1. Run `spl validate` and read the newest file in `.sprint/sprints/`.
2. For each story of the sprint, get its branch and its pull request, if any, yourself with `git branch -a`, `git log` and `gh` (if available), since the explorer has no shell. Use the `sprintloop:explorer` agent to read the stories' status and anything else in the files, and to answer with one line per story. Do not search files in this session: WebSearch and WebFetch are off while this skill runs, and the explorer searches the files.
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
