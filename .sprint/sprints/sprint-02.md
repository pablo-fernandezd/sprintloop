---
id: sprint-02
dates: { start: 2026-12-21, end: 2027-01-08 }
goal: Sprintloop installs as a Claude Code plugin; its hooks enforce the oracle and DoD locally, its skills run the ceremonies (DoR included), and CI applies the PR gates.
stories: [S-010, S-011, S-012, S-013, S-014, S-019, S-021]
---

## Notes

Holiday period: capacity is lower. S-011 can start as soon as S-002 is merged.

S-020 is reserved for the oracle integrity guard that the orchestrator proposed after S-008 (after each tool call, it checks the effect on the locked files on disk with git); it waits on the maintainer's decision and has no story file yet. S-021 was added on 2026-12-03 from the security review of S-010.
