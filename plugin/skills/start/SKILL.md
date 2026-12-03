---
name: start
description: Start work on one Sprintloop story. Checks the Definition of Ready first and stops if it fails, then branches, writes the spec commit and hands the story to the implementer.
argument-hint: S-NNN
allowed-tools: Bash(spl check dor:*)
disable-model-invocation: true
---

Start story $0. The Definition of Ready check below already ran; Claude Code stops this command before you see it if the check failed.

!`spl check dor "$0"`

## Steps

1. Read `CLAUDE.md`, `.sprint/workflow.yaml` and `.sprint/stories/$0.md`. You are the only writer of this story. If it is already `specified` or later, resume at the step that matches its status.
2. If the story is `backlog`, run `spl move $0 refined` and commit it alone as `chore($0): refine`.
3. Branch from the latest `main` as `s-NNN-<short-name>` (the story's number and title). One story, one branch.
4. Use the `sprintloop:test-author` agent to write the acceptance tests under `tests/acceptance/$0.*.test.ts` and fixtures under `tests/fixtures/locked/$0/`. Watch them fail for the right reason, then commit them alone as `test($0): ...`. That is the spec commit.
5. Run `spl move $0 specified`, then `spl move $0 in_progress`, each in its own commit.
6. Use the `sprintloop:implementer` agent to make the locked tests pass, in small commits with the trailer `Story: $0`. Never edit `tests/acceptance/**` or `tests/fixtures/locked/**` after the spec commit.

`spl` is the Sprintloop CLI: on PATH, through `npx spl`, or `node dist/cli.js` in the Sprintloop repository itself.

## Stop when

- `spl check dor` fails: Claude Code stops before this prompt. If you run it again and it fails, show its output and stop.
- A `spl move` fails: show its output and stop. Do not edit the workflow to get past a gate.
- A locked test looks wrong or contradicts the story: stop and report it. That is a valid outcome.
- The implementer reports the locked tests green: hand over to `/sprintloop:verify $0`.

## Output

```
Story: $0
Branch: s-NNN-<short-name>
Spec commit: <sha> (<n> tests, all failing before implementation)
Status: in_progress | stopped
Next: /sprintloop:verify $0 | <what blocks it>
```
