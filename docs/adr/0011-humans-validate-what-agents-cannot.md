# 11. Humans validate what agents cannot verify

Date: 2026-12-04 · Status: proposed

## Context

Sprintloop's gates check that the code does what the story's tests say: the locked acceptance tests (ADR 6), the Definition of Done, CI and the reviews. That is verification. It does not show that the story asked for the right thing, or that the result works for the people who will use it. That is validation, and an agent cannot do it alone:
- it knows the requirements only as written, not the need behind them;
- it cannot see a screen, use a device or feel a slow page the way a user does;
- it can be confidently wrong, and its tests can share its misunderstanding;
- it cannot take responsibility for legal, licensing, privacy or production decisions.

Today a human appears in two places: `human_approval` before a merge, which the maintainer delegated to an agent for this repository, and approved exceptions (ADR 10). Neither says what a person must check by hand on a given change, or keeps the evidence that they did.

The maintainer (Pablo, 2026-12-04) asked that the framework say clearly and concisely what humans must do, validate or test; that certain pull requests carry a checklist or a label for a person to validate against the needs and requirements; and that evidence such as images can or must be attached.

## Decision

1. **Each story says what a human must check.** A story can list `human_checks`: observable checks against a requirement, each one a sentence a person can tick, such as "the error message names the missing file". It also says whether evidence is `none`, `optional` or `required` (screenshots, a recording, a log, a link to a preview).
2. **Some changes always need human checks.** A story needs at least one human check when it changes:
   - how a user starts or uses the product, in a way tests cannot judge: a UI, a new or renamed command or flag, or the getting-started steps of the docs;
   - a security boundary: every risk `high` story, and any story whose security review names something only a person can check;
   - personal data, licensing, or anything legal;
   - a release, or anything that reaches production.

   Other stories may have none. A reworded message or doc does not need one, since the reviews read it. Refinement decides, and the Definition of Ready checks the rule.
3. **The pull request carries the checklist.** It has a "Human validation" section with one box per check, and the label `needs-human-validation`. A person does the checks, ticks each box, attaches the evidence where it is required, and sets `human-validated`. CI refuses the merge until that label is set and every box is ticked. The pull request also links where the person said the checks passed, in a place that identifies the person (their own message or decision card, like ADR 10's `approved_in`), because a label alone does not show who set it (see Consequences). Evidence carries no secrets and no personal data: in a public repository, whatever is attached to a pull request is public.
4. **Delegated merges stop there.** The delegation of merges to an agent covers verification gates only. A pull request with human checks waits for the person, as an exception does (ADR 10).
5. **The limits are written down.** `docs/limitations.md` lists the known limits of coding agents, with evidence, what Sprintloop's gates do about each, and which human check covers what the gates cannot. Each kind of human check above points to a limit there.
6. **Human checks are data.** The ledger and the sprint report count them per story, next to the gate failures, so that the evaluation can report what humans caught. When the person records the time the checks took and what they found, the report counts those too. The report work lands after the paper (S-042); until then the checks are recorded by hand in the pull request and the sprint file.

## Consequences

Some pull requests wait for a person, which costs time. With the rule in point 2, this should be a minority of the stories in this repository: the risk `high` ones, new commands and release work. Sprint 5 measures the real share. That cost is the point: it is spent where an agent's verification is known to be blind, and the report shows how much it caught.

The checks must stay short and concrete, or people will tick them without looking. Refinement writes them, and a reviewer can block a story whose checks are vague.

This repository is mostly a CLI and CI tooling. Its human checks are mostly about messages, documentation and the security boundaries of the gates. Projects that use Sprintloop for a product with a UI will need more of them.

With several teams (E10), the person who validates must have authority over the requirement, as for exceptions.

CI can tell a person from an agent only if agents act under their own identity, such as a GitHub App or a bot account. In this repository today, the agents act with the maintainer's own token, so a label they set looks like the maintainer's own. Until they have their own identity (issue #58, item 2), the link to the person's own message (point 3) is what shows that a person validated. The reviews check that it is there and says so; CI cannot.

Projects that adopt Sprintloop get the story fields, the pull request template's section, the check in `spl check pr` and `docs/limitations.md`. That page also lists, in one place, everything a person does in the loop.
