# 12. Security is checked on every pull request, every sprint and every release

Date: 2026-12-04 · Status: proposed

## Context

Code written by agents needs the same security work as code written by people, and some more:
- Generated code often contains known weakness patterns, and the agent can be confident that it is safe.
- An agent can name a package that does not exist, which an attacker can then publish.
- An agent reads untrusted text (issues, pull requests, files, tool output) that can carry instructions.
- An agent under a gate has a reason to weaken the gate, which is why the oracle is locked (ADR 6).

Sprintloop is itself a security boundary:
- `spl` runs on repositories that may be hostile;
- its GitHub Action judges pull requests from strangers;
- its hooks guard the oracle against the agent they constrain;
- its evaluation harness runs code that agents wrote.

Today security is checked per pull request, by risk: a security review for `medium`, plus a second-model review for `high`. So far they found blockers in most of the risky stories, among them S-022, S-023 and S-027. Nothing looks at a sprint's changes together, and there has been no release yet, so nothing has had an attack-focused test either.

The maintainer (Pablo, 2026-12-04) asked for rules on pentesting this application and on secure programming, with checks to pass every sprint or every major release.

## Decision

Security is checked at four levels.

1. **Every pull request, automatically, in CI:**
   - a dependency audit that fails on a high or critical advisory, unless a reviewed allowlist entry names it with a reason and an expiry date;
   - a secret scan of the diff;
   - static analysis for security patterns;
   - the list of new or changed runtime dependencies, printed for the reviewer.
2. **Every pull request, by risk.** As today: a clean-context review always, a security review for `medium` and `high`, and a second-model review for `high`.
3. **Every sprint, at the review:**
   - a security review of everything the sprint merged, read as a whole;
   - `docs/security/threat-model.md` updated with what changed;
   - each finding recorded with a severity, publicly or privately as **Disclosure** below says.

   A sprint does not close with an open `high` or `critical` finding, unless the maintainer approves carrying it (ADR 10).
4. **Every minor and major release, from v0.2.0, a pentest:**
   - an attack-focused test of what ships (the CLI, the GitHub Action, the plugin's hooks and, from v0.2, the evaluation harness), by agents working under written rules of engagement;
   - a human reads the report and signs it off;
   - the release waits until no `high` or `critical` finding is open.

   v0.1.0 ships before the first pentest, which runs before v0.2.0 and covers the v0.1 surfaces too. Before 1.0, an independent human pentest is recommended.

**Rules of engagement** for every pentest and security probe:
- only Sprintloop's own code;
- in sandboxes (scratch repositories, local bare remotes, containers), offline where possible;
- never third-party systems, real credentials or production data;
- no denial of service;
- no live model API calls beyond what a run needs;
- no pull requests, issues or comments on real GitHub repositories, this one included, except a scratch repository made for the test;
- never the private benchmark's hidden tests or solutions (E7).

**Disclosure.** The repository is public, so where a finding is recorded depends on whether it can be exploited in code that is on `main` or in a release:
- A finding that can be exploited there, and every `high` and `critical` one in that code, is recorded privately until its fix merges: in a draft GitHub security advisory, or the channel `SECURITY.md` names. Only then does it become a public `security` issue or a line in a committed report.
- Hardening and `low` findings, and findings in code that has not merged, go straight to public `security` issues or the pull request's review.
- A committed pentest report never holds the reproduction of an open exploitable finding. It is committed after the fixes, or with those findings reduced to their severity.

**Secure-coding rules** for writers live in `docs/security/secure-coding.md`, and reviewers check them. They start from what this repository's reviews have found:
- fail closed;
- no shell strings built from input;
- isolated git configuration;
- refuse symlinks and hard links where a path is trusted;
- least privilege in workflows, with actions pinned by commit SHA (today S-024's jobs and `action/action.yml` pin by SHA, and only the `check` job in `ci.yml` pins `actions/checkout` and `actions/setup-node` by tag; S-043 changes that);
- no secrets in logs, fixtures or transcripts.

The implementer and reviewer agents are pointed at that page (S-043), so that the rules reach the agents that write and review the code.

**Projects that adopt Sprintloop** get level 2 in `workflow.yaml`'s template, as today. Levels 1, 3 and 4 ship as templates: the CI jobs, the sprint security review, and the pentest skill with its rules of engagement, which a project adapts to its own surfaces. The secure-coding rules ship as a starting list.

## Consequences

CI gets slower and occasionally noisy. An allowlist entry is a recorded decision, not a silent skip.

The sprint review gains a fixed security item, and the release checklist gains a gate. Both are recorded in the sprint file, so that the paper can say what they cost and what they found; the sprint report counts the findings once S-044 merges, after the paper.

The pentests use the same agents that write the code. That is a known limit: they share blind spots. The human sign-off and the recommended independent pentest before 1.0 are there for it, and `docs/limitations.md` (ADR 11) says so.
