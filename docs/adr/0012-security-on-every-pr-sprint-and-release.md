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

Today security is checked per pull request, by risk: a security review for `medium`, plus a second-model review for `high`. So far they found blockers in most of the risky stories, among them S-022, S-023 and S-027. Nothing looks at a sprint's changes together, and no release has had an attack-focused test.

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
   - findings filed as issues labelled `security`, with a severity.

   A sprint does not close with an open `high` or `critical` finding, unless the maintainer approves carrying it (ADR 10).
4. **Every minor and major release, a pentest:**
   - an attack-focused test of what ships (the CLI, the GitHub Action, the plugin's hooks and, from v0.2, the evaluation harness), by agents working under written rules of engagement;
   - a human reads the report and signs it off;
   - the release waits until no `high` or `critical` finding is open.

   Before 1.0, an independent human pentest is recommended.

**Rules of engagement** for every pentest and security probe:
- only Sprintloop's own code;
- in sandboxes (scratch repositories, local bare remotes, containers), offline where possible;
- never third-party systems, real credentials or production data;
- no denial of service;
- no live model API calls beyond what a run needs.

Findings stay private until fixed, through `SECURITY.md`.

**Secure-coding rules** for writers live in `docs/security/secure-coding.md`, and reviewers check them. They start from what this repository's reviews have found:
- fail closed;
- no shell strings built from input;
- isolated git configuration;
- refuse symlinks and hard links where a path is trusted;
- least privilege in workflows, with actions pinned by commit SHA;
- no secrets in logs, fixtures or transcripts.

## Consequences

CI gets slower and occasionally noisy. An allowlist entry is a recorded decision, not a silent skip.

The sprint review gains a fixed security item, and the release checklist gains a gate. Both are counted in the sprint report, so that the paper can say what they cost and what they found.

The pentests use the same agents that write the code. That is a known limit: they share blind spots. The human sign-off and the recommended independent pentest before 1.0 are there for it, and `docs/limitations.md` (ADR 11) says so.
