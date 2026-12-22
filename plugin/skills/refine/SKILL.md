---
name: refine
description: Refine one Sprintloop story until it passes the Definition of Ready, then move it to refined. Use on a backlog story whose criteria, risk, scope or dependencies are missing or unclear.
argument-hint: S-NNN
disable-model-invocation: true
---

Refine story $0.

## Steps

1. Read the story's status: refine only a `backlog` or `refined` story. Past `refined`, its spec commit exists, so stop.
2. Run `spl check dor $0` and read `.sprint/stories/$0.md`, its epic and `.sprint/workflow.yaml`.
3. Use the `sprintloop:refiner` agent to fix what is missing: acceptance criteria written as Given/When/Then, risk (low | medium | high), a non-empty `scope.include`, and `depends_on`.
4. Have it set the fields that say what a person must check:
   - Set `touches` to the kinds of change in ADR 11 point 2 that the story makes: `usage`, `security`, `legal`, `release`, or none (`[]`).
   - When `human_checks.required_for` in `.sprint/workflow.yaml` names the story's risk or one of those kinds, write at least one human check: an observable sentence that a person can tick.
   - Set `evidence` to `none`, `optional` or `required`.
5. Keep each criterion observable and testable. Do not add a criterion the story does not need.
6. Run `spl check dor $0` again until it passes, then `spl move $0 refined`.
7. Commit the story file alone as `chore($0): refine ...` with the trailer `Story: $0`.

## Stop when

- `spl check dor $0` passes and the story is `refined`.
- The story is past `refined`: changing its criteria is a new story or a reviewed exception (ADR 0006).
- `spl` is not on PATH: stop and say so.
- A dependency is not merged or done: report it. Refining cannot fix it.
- The story needs a decision from the maintainer (scope, risk, a criterion): ask, and do not guess.

## Output

```
Story: $0
Definition of Ready: pass | fail
Changed: <field>: <old> -> <new>
Open questions: <question> (or "none")
Status: refined | backlog
```
