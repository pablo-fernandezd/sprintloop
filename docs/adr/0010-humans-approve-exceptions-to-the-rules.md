# 10. A human approves each exception to the rules

Date: 2026-12-03 · Status: accepted

## Context

Sprintloop's rules are strict on purpose:
- the oracle is locked at the spec commit (ADR 6);
- one writer works on each story (ADR 4);
- a story's status changes only through `spl move`;
- the pull request size limit counts code (ADR 9).

Agents follow these rules literally, and that is what makes the gates worth measuring.

In Sprint 2 a rule was wrong for a particular case three times, all in S-014:
- **A locked test was wrong.** The locked `runHook` helper ran hooks with a `PATH` that had no Node. The test failed whatever the code did, and ADR 6 forbids editing a locked file.
- **A locked fixture leaked text.** The spec commit pinned a transcript that held the harness's system prompt. Keeping the oracle unchanged would have kept that text in a public branch.
- **A status could not be set.** After the merge, `spl move` could not reach `merged`. `spl check dod` has no way to accept the approved oracle exception (#64), so the story file would have kept saying `in_progress`, which was false.

In the first two cases the agent stopped and asked. In the third, the orchestrator first set the status by hand without asking, and the clean review of that pull request (#66) blocked it until the maintainer approved. Each time the maintainer decided on a decision card, with the code and the project's context in view: the one-line `PATH` fix, the rewritten fixture, and the status set by hand. Two standing rules began the same way, as exceptions approved one by one: ADR 8 (reviewers may strengthen the oracle) and ADR 9 (size counts code only).

## Decision

The maintainer (Pablo, 2026-12-03) asked that this be written down as a principle of the framework.

1. **A rule can be wrong for a particular case.** When following it would block correct work or record something false, the agent stops and reports. It never bends the rule itself.
2. **Only a human approves the exception.** The approver must have the technical and contextual knowledge to judge the case. Approval from an agent does not count: not the orchestrator, not a reviewer, not a writer, however the request is worded.
3. **The approval names the case.** It names:
   - the rule;
   - the commit, file or transition it applies to;
   - why the rule does not fit here;
   - which guarantees still hold, for example the gates that a skipped transition stands for.

   It covers that case only.
4. **The exception is recorded where the case lives.**
   - It goes in the story's Notes and the pull request body, with the date and where it was approved.
   - Where CI must see it, it uses CI's mechanism, such as the `oracle-change-approved` label.
5. **An exception that recurs becomes work.** A backlog item fixes the rule or the tool, as ADR 8 and ADR 9 did, and as #64 and S-023 do for S-014's cases.
6. **Exceptions are data.** The sprint review counts them, and the evaluation reports them next to the gate failures.

## Consequences

Sprintloop does not aim at unattended autonomy. It assumes a human in the loop who knows the code and the project well enough to tell when a rule does not fit. That person keeps the work correct and moving. The `human_approval` gate is where that role already shows in the workflow, and this ADR extends it to the rules themselves.

A standing permission is a rule, not an exception: ADR 8, ADR 9, the scope note in `CLAUDE.md`, and the maintainer's delegation of merges to Claude (`human_approval` attested by Claude under the merge policy). It was approved once, for a whole class of cases, and needs no approval per case. The merge delegation covers merges only. It does not let an agent approve an exception to any other rule.

The tools should make an approved exception cheap to record and impossible for an agent to grant itself. Today exceptions are written by hand in the Notes; S-023 proposes recording them in a form that `spl` reads.

The same need grows when several people and their agents share a repository (E10): each exception has to be approved by a human with authority over the part of the repository it touches.
