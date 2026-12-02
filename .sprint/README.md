# `.sprint/`

This directory is the source of truth for **what** is built and **why**. GitHub Issues and milestones mirror it for visibility.

| Path | Contents |
| --- | --- |
| `workflow.yaml` | States, allowed transitions, gates, protected oracle paths, limits and risk tiers |
| `epics/E*.md` | One file per epic: goal and story list |
| `stories/S-*.md` | One file per story: front matter (id, epic, status, risk, sprint, dependencies, scope), the story and Given/When/Then acceptance criteria |
| `sprints/sprint-NN.md` | Sprint goal, stories, capacity, review and retrospective |
| `ROADMAP.md` | Releases and their sprints |

## Rules

- One story, one branch (`s-NNN-short-name`), one pull request.
- A story is only worked on once it passes the Definition of Ready (`gates.dor` in `workflow.yaml`).
- Acceptance tests for a story are committed before its implementation and are locked while it is `in_progress`.
- Stories for a sprint are refined during the previous sprint; later epics stay at epic level.
