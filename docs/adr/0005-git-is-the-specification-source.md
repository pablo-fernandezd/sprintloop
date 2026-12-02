# 5. Git is the source of truth for specifications; the tracker mirrors status

Date: 2026-12-02 · Status: accepted

## Context

Agents read files better than tracker APIs, specifications need review and history, and the project should not be locked to one tracker.

## Decision

Epics, stories, acceptance criteria and the workflow live in `.sprint/` in the repository. GitHub Issues and milestones mirror them for visibility (E5). Other trackers (Jira, Linear) come later as adapters.

## Consequences

Specification changes go through pull requests. The sync must be idempotent and must not overwrite repository content with tracker edits without the workflow rules.
