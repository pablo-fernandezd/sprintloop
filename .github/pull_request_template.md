## Story

Story: S-NNN <!-- one story per PR -->
Risk: low | medium | high

## What changed

<!-- One or two sentences. -->

## Acceptance evidence

| Criterion | Test | Result |
| --- | --- | --- |
| AC1 | `tests/acceptance/S-NNN...` | pass |

## Gates run

- [ ] `npm run check` passes locally
- [ ] Acceptance tests unchanged since the spec commit (`git diff <spec-commit> -- tests/acceptance`), except reviewer-written `-strict` files (ADR 0008)
- [ ] Only paths in the story's `scope.include` changed (or the extra ones are explained below)
- [ ] Story file status updated

## Cost

<!-- Agent used, model, tokens or session cost if known. "n/a" for human-only work. -->

## Notes for the reviewer

<!-- Anything outside scope, risks, follow-ups. -->
