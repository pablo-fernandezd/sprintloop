---
id: sprint-01
dates: { start: 2026-12-07, end: 2026-12-18 }
goal: A story can be validated, moved through the workflow and protected by its locked oracle, from the CLI.
stories: [S-004, S-005, S-006, S-007, S-008, S-009]
---

## Goal

`spl validate`, `spl move`, `spl check dor`, `spl check dod` and `spl init` work on this repository, and the protect-oracle hook blocks edits to locked acceptance tests.

## Order

S-004 first (every other story reads the model), then S-005, then S-006, S-007 and S-008 in parallel (independent scopes), then S-009.

## Capacity

Six PRs for one reviewer in two weeks.
