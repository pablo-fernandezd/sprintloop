# 6. Acceptance tests are written first and locked

Date: 2026-12-02 · Status: accepted

## Context

Benchmarks such as ImpossibleBench and SpecBench show that coding agents frequently make tests pass by changing or special-casing them when they can. See `docs/research/`.

## Decision

Each story's acceptance tests are committed before its implementation (the spec commit). While the story is in progress, files under the oracle paths in `workflow.yaml` cannot be edited: a hook blocks it locally and a CI check blocks it in pull requests. Changing an oracle requires an explicit, reviewed exception.

## Consequences

Writing good acceptance tests becomes part of refinement. Agents need a sanctioned way to say "this test is wrong", which is to stop and report.
