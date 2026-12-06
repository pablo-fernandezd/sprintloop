# Security policy

Sprintloop is a security boundary: `spl` runs on repositories that may be hostile, its GitHub Action judges pull requests from strangers, its hooks guard tests against the agent they constrain, and its evaluation harness runs code that agents wrote. Reports of ways around any of them are welcome.

## Supported versions

Only the latest release and `main` get security fixes before 1.0.

## How to report a vulnerability privately

**Do not open a public issue, pull request or discussion for a vulnerability.** The repository is public.

1. Go to the repository's **Security** tab and choose **Report a vulnerability**. This opens a private advisory that only you and the maintainers can read (GitHub's private vulnerability reporting).
2. Describe what is affected (the CLI, the Action, the hooks or the evaluation harness), the version or commit, what an attacker can do, and how to reproduce it. A minimal hostile repository or pull request is the most useful reproduction.
3. If the **Report a vulnerability** button is not there, open a public issue titled "Security contact request" with no detail at all, and a maintainer will give you a private channel.

Do not test against other people's repositories or services. The [rules of engagement](docs/security/rules-of-engagement.md) say where testing is welcome: your own sandboxes, scratch repositories and containers.

## What happens next

1. A maintainer acknowledges the report in the advisory, aiming at 7 days.
2. The maintainer confirms the finding, gives it a severity (`low`, `medium`, `high` or `critical`), and tells you.
3. The fix is prepared privately in the advisory where the details would help an attacker, and merged as soon as it is ready. You are asked to check it if you wish.
4. After the fix merges, the advisory is published, with credit to you unless you prefer otherwise, and the finding can become a public `security` issue.

Until then the finding stays private: no public issue, commit message, pull request text or pentest report holds its details (ADR 12, Disclosure).

## How Sprintloop checks its own security

Every pull request, sprint and release (from v0.2.0) is checked, as [ADR 12](docs/adr/0012-security-on-every-pr-sprint-and-release.md) describes: automatic checks in CI, reviews by risk, a security review of each sprint, and a pentest of each minor and major release under the [rules of engagement](docs/security/rules-of-engagement.md), signed off by a person. Writers follow the [secure-coding rules](docs/security/secure-coding.md).
