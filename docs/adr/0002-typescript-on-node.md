# 2. TypeScript on Node 22

Date: 2026-12-02 · Status: accepted

## Context

Sprintloop ships a CLI, Claude Code hooks, a GitHub Action and plugin tooling. Claude Code and the Claude Agent SDK have first-class TypeScript support, and npm is the natural distribution channel for CLIs used next to Claude Code.

## Decision

Write the core and CLI in strict TypeScript (ESM) on Node 22. Use Biome for lint and format and Vitest for tests.

## Consequences

One language for CLI, hooks and Action. Contributors need Node 22. Hooks start a Node process, so they must stay fast (no heavy imports on the hook path).
