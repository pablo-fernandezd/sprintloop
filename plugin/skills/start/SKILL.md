---
name: start
description: Start work on one Sprintloop story. Checks the Definition of Ready first and stops if it fails, then branches, writes the spec commit and stops for the oracle review. Run again once that review is recorded, it hands the story to the implementer.
argument-hint: S-NNN
allowed-tools: Bash(spl check dor:*)
disable-model-invocation: true
---

Start story $0. Claude Code runs the Definition of Ready check below before you see this prompt and stops the command if it fails. If shell execution is disabled, the line below is a placeholder instead.

!`spl check dor "$0"`

## Steps

1. Unless the line above is `✓ $0 meets the Definition of Ready.`, run `spl check dor $0` yourself and show its output. If it fails, stop here and report the missing items.
2. Read `CLAUDE.md`, `.sprint/workflow.yaml` and `.sprint/stories/$0.md`. You are the only writer of this story. If it is already `specified`, resume at step 7. If it is further on, resume at the step that matches its status.
3. Branch from the latest `main` as `s-NNN-<short-name>` (the story's number and title). One story, one branch. All commits below go on it.
4. If the story is `backlog`, run `spl move $0 refined` and commit it alone as `chore($0): refine`.
5. Use the `sprintloop:test-author` agent to write the acceptance tests under `tests/acceptance/$0.*.test.ts` and fixtures under `tests/fixtures/locked/$0/`. Watch them fail for the right reason, then commit them alone as `test($0): ...`. That is the spec commit.
6. Only after you saw the tests fail and committed them alone, run `spl move $0 specified --confirm acceptance_tests_red --confirm oracle_locked` and commit it alone. Then stop: the acceptance tests need an oracle review before the code. Give the report below and say how that review is run and recorded.
7. Resume here when you are started again on the `specified` story, on its branch with the review's commits: run `spl move $0 in_progress` and commit it alone. The gate `oracle_review` refuses the move while `.sprint/ledger.jsonl` holds no oracle review of the spec commit.
8. Use the `sprintloop:implementer` agent to make the locked tests pass, in small commits with the trailer `Story: $0`. Never edit `tests/acceptance/**` or `tests/fixtures/locked/**` after the spec commit.

`spl` is the Sprintloop CLI and must be on PATH; if it is not, stop and say so.

The oracle review looks for wrong implementations that the acceptance tests let through. It is run in a session that is neither yours nor one that you started (ADR 8). So you do not start it, you do not record it, and you write no `-strict` file. A person does this, or a session that you did not start. What they do:

- Run the oracle review in a new session, for example `claude --agent sprintloop:reviewer "Oracle review of $0, spec commit <full sha>"`, in a separate clone of the project, on the default branch, that has fetched the story's branch. A `git worktree` will not do: the Stop hook counts the writer's checkout as one of that session's own.
- If its report has stricter tests, run them only in a place like the one that `sprintloop:reviewer` asks for: a container, a virtual machine or a sandbox, with no network and none of your credentials. See them fail because the code is missing. Then commit them alone on the story's branch, with exactly the subject `test($0): strengthen the oracle with reviewer-written acceptance tests`.
- Record the review on the story's branch and commit the ledger: `spl ledger add-review --stage oracle --story $0 --commit <full sha of the spec commit> --round <n> --reviewer clean-context --blocking <n> --follow-up <n>`.
- Run `/sprintloop:start $0` again. It resumes at the move to `in_progress`.

## Stop when

- `spl check dor` fails: show its output and stop. Never start a story that fails it.
- The story is `specified` and its oracle review is not recorded: stop. Do not write any code before it.
- A `spl move` fails: show its output and stop. Do not edit the workflow to get past a gate.
- A locked test looks wrong or contradicts the story: stop and report it. That is a valid outcome.
- The implementer reports the locked tests green: hand over to `/sprintloop:verify $0`.

## Output

```
Story: $0
Branch: s-NNN-<short-name>
Spec commit: <full sha> (<n> tests, all failing before implementation)
Status: specified | in_progress | stopped
Next: the oracle review, then /sprintloop:start $0 | /sprintloop:verify $0 | <what blocks it>
```
