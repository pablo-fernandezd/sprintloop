# 9. The pull request size limit counts code only

Date: 2026-12-02 · Status: accepted

## Context

`limits.max_pr_changed_lines` (600) was meant to keep pull requests reviewable. Every Sprint 1 story built so far (S-004 to S-008) exceeded it, mostly because of tests: the locked acceptance tests and their fixtures, reviewer-written strict tests (ADR 8) and unit tests. A limit that counts tests pushes writers to write fewer of them.

## Decision

The maintainer (Pablo, 2026-12-02) decided that the limit counts code only. The following do not count:

- tests and fixtures (`tests/**`);
- documentation: `docs/**` and the Markdown files at the repository root (`README.md`, `CLAUDE.md`, `CONTRIBUTING.md`);
- the `.sprint/` files;
- the generated lockfile (`package-lock.json`).

Everything else counts as code. That includes `src/`, `action/` and `plugin/` (the plugin's Markdown agents and skills too, since they are its behaviour), `templates/`, and configuration such as `package.json`, `tsconfig.json`, `biome.json` and `.github/**`. A pull request whose code is over the limit needs the maintainer's explicit approval, or a split.

ADR 8 rule 6 is now covered by this rule, since the strict files are tests.

## Consequences

S-010's size check counts code only, and reports tests and fixtures separately. S-008 was split (S-019) because its code alone was over the limit.
