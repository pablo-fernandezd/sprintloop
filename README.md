# Sprintloop

**Governed, measured agile execution for Claude Code agents.**

Spec-driven tools (Spec Kit, BMAD, OpenSpec) already turn ideas into specs and task lists. Sprintloop covers what happens next: running those stories with agents under rules that hold even when the agent would rather not follow them.

- **One writer per story.** Each story is implemented by a single agent on its own branch and worktree. Parallelism happens across independent stories, never inside one.
- **Artifacts, not conversations.** Epics, stories, acceptance criteria, tests and decisions are versioned files in the repository.
- **A test oracle the implementer cannot edit.** Acceptance tests are committed first and locked by a hook while the story is in progress; CI checks they did not change.
- **Deterministic gates.** Definition of Ready and Definition of Done are commands and hooks, not instructions in a prompt.
- **Measured sprints.** Capacity and velocity come from recorded tokens, time, gate failures and rework, not story points.
- **Evidence-based retrospectives.** Changes to skills and prompts are proposals until an evaluation shows they help.
- **A human approves each exception.** When a rule does not fit a case, the agent stops. A maintainer who knows the code and the project's context approves the exception by name, and it is recorded ([ADR 10](docs/adr/0010-humans-approve-exceptions-to-the-rules.md)).
- **People validate what agents cannot verify** (proposed). Gates show the code meets its tests; a person checks it meets the need. Stories list their human checks, and pull requests carry them as a checklist with evidence ([ADR 11](docs/adr/0011-humans-validate-what-agents-cannot.md)).
- **Security at every level** (proposed). Automatic checks on every pull request, reviews by risk, a security review every sprint, and a pentest before every minor and major release from v0.2.0 ([ADR 12](docs/adr/0012-security-on-every-pr-sprint-and-release.md)).

## Where a person is needed

Agents verify, people validate: [`docs/limitations.md`](docs/limitations.md) lists the known limits of coding agents, what Sprintloop's gates do about each and what a person must still check, as [ADR 11](docs/adr/0011-humans-validate-what-agents-cannot.md) asks, and ends with everything a person does in the loop.

## Status

v0.2.0, published as a GitHub release (not on npm) on 2026-12-13: v0.1.0's CLI, locked oracle, executable Definitions of Ready and Done, plugin, GitHub sync, ledger and sprint report, plus the evaluation harness (`spl bench`), the limits of coding agents, CI security checks and the first release pentest ([report](docs/security/pentests/0.2.0.md)). Sprint 7 closes security findings and follow-ups while the study's pilot waits. See [`.sprint/ROADMAP.md`](.sprint/ROADMAP.md) and the [MVP backlog](.sprint/stories/).

## How it will fit with Claude Code

| Agile concept | Mechanism |
| --- | --- |
| Backlog, epics, stories | `.sprint/` files, mirrored to GitHub Issues and milestones |
| Definition of Ready | `spl check dor`, run before a story starts |
| Locked acceptance tests | `PreToolUse` hook plus a CI check |
| Definition of Done | `spl check dod`, run from the `Stop` hook; CI runs `npm run check` and the pull request gates |
| Roles | Plugin agents: refiner, test-author, implementer, reviewer, explorer |
| Ceremonies | Plugin skills: `/sl:refine`, `/sl:plan-sprint`, `/sl:start`, `/sl:verify`, `/sl:pr`, `/sl:standup`, `/sl:retro` |
| Metrics | Ledger of tokens, time and gate results; `spl report` |

## Research

The design is based on a review of multi-agent software engineering research and existing tools: see [`docs/research/`](docs/research/). The project also aims at a peer-reviewed evaluation of this governance layer.

## License

[Apache License 2.0](LICENSE).
