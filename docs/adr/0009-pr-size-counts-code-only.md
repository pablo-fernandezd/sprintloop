# 9. The pull request size limit counts code only

Date: 2026-12-02 · Status: accepted

## Context

`limits.max_pr_changed_lines` (600) was meant to keep pull requests reviewable. In Sprint 1 every story exceeded it, mostly because of tests: the locked acceptance tests and their fixtures, reviewer-written strict tests (ADR 8) and unit tests. A limit that counts tests pushes writers to write fewer of them.

## Decision

The maintainer (Pablo, 2026-12-02) decided that the limit counts code only. The following do not count: tests and fixtures (`tests/**`), documentation (`docs/**`, Markdown files) and the `.sprint/` files. Code in any other directory counts, for example `src/`, `action/` and `plugin/`. A pull request whose code is over the limit needs the maintainer's explicit approval, or a split.

ADR 8 rule 6 is now covered by this rule, since the strict files are tests.

## Consequences

S-010's size check counts code only, and reports tests and fixtures separately. S-008 was split (S-019) because its code alone was over the limit.
