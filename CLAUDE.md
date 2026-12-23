# Working agreements for agents and humans

This repository is built with its own method (Sprintloop). Read `.sprint/README.md` and `.sprint/workflow.yaml` before starting any work.

## The loop

1. Work only on a story that passes the Definition of Ready (`gates.dor` in `.sprint/workflow.yaml`). If it does not, stop and say what is missing.
2. One story, one branch named `s-NNN-short-name`, one pull request. Do not mix stories.
3. Write the acceptance tests first under `tests/acceptance/` (one file per story at the spec commit, named `S-NNN.*.test.ts`), see them fail, and commit them alone as `test(S-NNN): ...`. That commit is the story's spec commit. Then move the story to `specified` and stop: a reviewer that the writer did not start reviews those tests before the code (`docs/adr/0014-the-oracle-is-reviewed-before-the-code.md`), and `spl move S-NNN in_progress` waits for its record.
4. After the spec commit, **never edit files under `tests/acceptance/` or `tests/fixtures/locked/`**. If a test looks wrong or contradicts the story, stop and report it: that is a valid outcome, not a failure. During either review, of the tests or of the pull request, the clean-context reviewer who shows that the locked tests let through a mutant that breaks an acceptance criterion may add stricter tests in a new `-strict` file, following `docs/adr/0008-reviewers-may-strengthen-the-oracle.md`; the story's writer never does.
5. Implement in small commits (`feat(S-NNN): ...`, `fix(S-NNN): ...`, `refactor(S-NNN): ...`), each ending with a `Story: S-NNN` trailer.
6. Definition of Done before opening the PR: `npm run check` passes, every acceptance criterion has a test, and the story file's status is updated.
7. Open the PR with the template. Fill in evidence (commands run and their output) and token usage if known.

## Scope

- Touch only paths listed in the story's `scope.include`. If you need more, say so in the PR and explain why.
- Keep the code in a PR under 600 changed lines (`limits.max_pr_changed_lines`). Tests and fixtures, `docs/`, the root Markdown files, `.sprint/` and `package-lock.json` do not count; everything else does, including `plugin/` and `templates/` (ADR 0009).

## Code

- TypeScript, ESM, strict. Node 22. No `any` without a comment explaining why.
- Lint and format with Biome (`npm run format`). Tests with Vitest.
- Unit tests go in `tests/unit/`, mirroring `src/`.
- No new runtime dependency without saying why in the PR; check that the package exists and is maintained.

## Commands

| Command | What it does |
| --- | --- |
| `npm run check` | lint + build + all tests (the local Definition of Done) |
| `npm run format` | apply Biome formatting and safe fixes |
| `npm test` | tests only |
