---
name: standup
description: Report where the current Sprintloop sprint stands. Read-only summary of stories by state, open pull requests, blockers and the next step for each story.
disallowed-tools: Write Edit NotebookEdit WebSearch WebFetch
disable-model-invocation: true
---

Stand-up for the current sprint.

## Steps

1. Run `spl validate` and read the newest file in `.sprint/sprints/`.
2. For each story of the sprint, get its branch and its pull request, if any, yourself with `git branch -a`, `git log` and `gh` (if available), since the explorer has no shell. Read the stories' status and anything else you need in the files yourself with Read, or with Bash (this session has no Grep or Glob tool), and write one line per story. If you prefer, you may instead hand that reading to the `sprintloop:explorer` agent, which answers with one line per story: that option helps when there are many files to go through or a long ledger. WebSearch and WebFetch are off while this skill runs.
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
