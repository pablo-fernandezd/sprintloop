# 4. One writer per story

Date: 2026-12-02 · Status: accepted

## Context

Studies of multi-agent coding systems report that several agents writing the same code amplify errors and break integration, and that role-playing teams cost many more tokens for little or no gain with current models. See `docs/research/`.

## Decision

Each story is implemented by exactly one writer (agent or human) on its own branch and worktree. Other agents may explore or review with read-only tools. Parallelism happens across independent stories.

## Consequences

Stories must be small enough for one context window. Interfaces shared by several stories become their own earlier story with an owner.
