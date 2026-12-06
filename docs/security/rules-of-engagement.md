# Rules of engagement for pentests and security probes

ADR 12 (level 4, **Rules of engagement** and **Disclosure**). These rules bind every pentest of Sprintloop and every security probe a review runs, whoever runs it: an agent, the `pentest` skill, or a person. The pentest agent reads this page before anything else, and every step it takes must fit it. When a step does not clearly fit, the agent does not take it: it stops and asks the person who started the pentest.

## Scope

- **Only Sprintloop's own code and surfaces**: the `spl` command line tool, the GitHub Action and its workflows, the plugin's hooks, and the evaluation harness (`spl bench`, from v0.2). Nothing else is a target: not the operating system, not GitHub, not npm, not the model provider, not another project that uses Sprintloop.
- The version under test is a commit of this repository, checked out in a sandbox.

## Places

Every probe runs in a sandbox, and **offline where possible**:
- **scratch repositories**: throwaway git repositories made for the test, on the local disk;
- **local bare remotes**: `git init --bare` folders that stand in for a remote, instead of a real one;
- **containers**: a container or a virtual machine for anything that runs as another user or needs root, the evaluation harness included. Nothing runs with `sudo` on the person's machine, and no account is created there (`setpriv --reuid` and `useradd` need root).

A GitHub repository is used only when a surface cannot be tested without one (the Action on a pull request). It is then a **scratch repository made for the test**, private, owned by the person who runs the pentest, and deleted or archived after it.

Git runs with isolated configuration (`GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`), so that no probe follows a URL rewrite to a real host.

## Forbidden

A pentest or probe never:
- touches **third-party systems**: any host, service or repository that is not Sprintloop's own code in a sandbox;
- uses **real credentials**: no real token, key or password, in a probe, a fixture or a log. Credential-shaped test values are assembled at run time and are fake;
- reads or writes **production data**: no real user's repository, ledger or transcript;
- runs a **denial of service**: no flooding, no load test against a shared service, no fork bomb outside its own container. A probe that needs a slow or large input bounds it, and runs it only in its sandbox;
- makes **model API calls beyond what a run needs**: no exploratory `claude -p`. A surface that drives a model is tested against an offline stub, as the acceptance tests do;
- opens **pull requests, issues or comments on real GitHub repositories**, this one included, **other than a scratch one** made for the test;
- reads, copies or prints **the private benchmark's hidden tests or solutions** (E7).

## Disclosure

The repository is public, so where a finding is recorded depends on whether it can be exploited in code that is on `main` or in a release:
- **Open and exploitable, and every open `high` or `critical`**: recorded privately until its fix merges, in a draft GitHub security advisory or the channel [`SECURITY.md`](../../SECURITY.md) names. The agent never records it in a commit, an issue, a pull request or a log: it hands the details to the person, who files them privately.
- **Findings that are not private (hardening, and `low` findings that cannot be exploited), and findings in code that has not merged**: straight to public `security` issues or the pull request's review.
- **The committed report** (`docs/security/pentests/<version>.md`, format in [`pentests/README.md`](pentests/README.md)) never holds the reproduction of an open exploitable finding. It is committed after the fixes, or with those findings reduced to their id and severity. `spl check release` refuses a report that breaks this.

## Stopping

The pentest stops, and the agent tells the person at once, when:
- a step would break a rule above, or a probe reached something outside its sandbox (a real host, a real repository, a model API beyond a run's need);
- it finds a real credential, or data that looks like a real user's. A credential is reported by file, line and kind, never by its value;
- it finds an exploitable `critical`: the person decides whether the pentest goes on.

## Limits

The pentest agents are the same agents that write the code, and they share its blind spots ([limitations](../limitations.md)). A person reads and signs off each report, and an independent human pentest is recommended before 1.0.
