---
name: refine
description: Refine one Sprintloop story until it passes the Definition of Ready, then move it to refined. Use on a backlog story whose criteria, risk, scope or dependencies are missing or unclear.
argument-hint: S-NNN
disable-model-invocation: true
---

Refine story $0.

## Steps

1. Run `spl check dor $0` and read `.sprint/stories/$0.md`, its epic and `.sprint/workflow.yaml`.
2. Use the `sprintloop:refiner` agent to fix what is missing: acceptance criteria written as Given/When/Then, risk (low | medium | high), a non-empty `scope.include`, and `depends_on`.
3. Keep each criterion observable and testable. Do not add a criterion the story does not need.
4. Run `spl check dor $0` again until it passes, then `spl move $0 refined`.
5. Commit the story file alone as `chore($0): refine ...` with the trailer `Story: $0`.

## Stop when

- `spl check dor $0` passes and the story is `refined`.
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
