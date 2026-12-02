# Research

The design of Sprintloop comes from a review done in December 2026 of:

1. Research on LLM multi-agent systems for software engineering (MetaGPT, ChatDev, AgileCoder, AgileGen, Agentless, CodeR, MAGIS, SWE-agent) and on when multi-agent setups help or hurt (MAST, scaling studies, single- vs multi-agent comparisons).
2. Existing orchestration and spec-driven tools usable with Claude Code (Spec Kit, BMAD, OpenSpec, CCPM, Taskmaster, Backlog.md, claude-squad, agent teams).
3. Claude Code extension points (subagents, skills, hooks, plugins, MCP, headless mode, GitHub Actions) and tracker integration.
4. Quality practices for agent-written code (test tampering, deterministic gates, review, CI security, metrics).

The full report, in Spanish, is kept as a shared document by the maintainer. Its main conclusions:

- Structure (artifacts, verification, bounded context) matters more than the number of agents or the richness of roles.
- One writer per story; other agents review or explore with clean, read-only context.
- Verification is the core infrastructure: agents game editable tests, and LLM reviewers produce many false positives.
- Capacity should be measured in recorded cost and time, not story points.
- Retrospective changes to prompts and skills need an evaluation before adoption.

A research plan for a peer-reviewed evaluation (preregistered ablation of the governance layer, focused on preventing test tampering) is tracked in epics E7 and E8.
