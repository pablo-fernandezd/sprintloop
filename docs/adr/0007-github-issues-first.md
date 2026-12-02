# 7. GitHub Issues first as the tracker

Date: 2026-12-02 · Status: accepted

## Context

Teams track agile work in Jira, Linear or GitHub. Sprintloop keeps the specification in git (ADR 5), so a tracker is a mirror for people, not the source of truth. The first adapter should sit next to the code, pull requests and CI that the gates already use.

## Decision

The first tracker adapter targets GitHub Issues: one issue per epic and per story, sub-issues for the epic hierarchy, labels for type, risk and status, and milestones for sprints. `spl sync` (S-015, S-016) pushes `.sprint/` to issues and pulls back only fields that people edit there. GitHub Projects v2 boards are optional and come later, because they need the GraphQL API. Jira and Linear adapters follow after the paper.

## Consequences

Contributors need only a GitHub account. Board views are limited to what issues, labels and milestones offer until Projects v2 support lands. The adapter interface must stay tracker-neutral so that Jira and Linear can be added without changing `.sprint/`.
