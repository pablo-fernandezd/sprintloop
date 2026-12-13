# Threat model

What Sprintloop protects, from whom, where the boundaries are, what stops each threat today, and what is left. It is updated at every sprint review from Sprint 5 on, with what the sprint changed (ADR 12, level 3), and the sprint's security review checks it.

This first version was written by hand at Sprint 5's review, from that review's three parts (CI and the judge, the plugin and its hooks, the evaluation harness), and describes the code at c678262. S-044 will make the review a step of the sprint review skill.

What it leaves out: findings that are open and can be exploited on `main` or in a release are recorded privately until their fix merges, and join this file after that ([ADR 12](../adr/0012-security-on-every-pr-sprint-and-release.md), Disclosure). To report one, see [`SECURITY.md`](../../SECURITY.md). Testing follows the [rules of engagement](rules-of-engagement.md), and writers follow the [secure-coding rules](secure-coding.md).

## CI and the pull request judge

**Assets.**
- The merge verdict: `spl-verdict`, and the check runs the merger reads.
- The oracle: the locked files, and the configuration that decides which files are locked and how they run.
- The release verdict, from `spl check release`.
- Private findings and pentest reports.
- The runners' tokens: `GITHUB_TOKEN` with `contents: read`, and each run's artifact and cache token. No workflow holds a repository secret.

**Actors.**
- **A pull request author** (a stranger's fork, or a writer session using the maintainer's token) controls the head: code, tests outside the oracle, `package.json`, the lockfile, the merge ref's workflow files, commits, title and body; with write access, labels too.
- **The merger** (the orchestrator, under the maintainer's delegation) decides from the checks and the reviews; `main` has no branch protection (#33).
- **The maintainer** approves exceptions, signs off pentests and owns the repository settings.

**Boundaries and entry points.** `pull_request` events (opened, synchronize, reopened, labeled, unlabeled, edited) start five jobs:
- `check` runs the head with no isolation.
- `spl-locked-tests` installs the head without scripts, through the base's `registry-only.jq`, then runs its scripts, build and tests inside the base's `isolate-locked-tests.sh` (no network, sudo, Docker or runner files; S-046), and uploads one report. A later step, where no code of the head runs, publishes the report's SHA-256 as a job output (S-054).
- `spl-gates` runs no code of the head. It judges only a report whose SHA-256 is the one `spl-locked-tests` published, and fails, naming both values, when they differ or the output is missing (S-054). The two steps of that check are in `ci.yml`, not in the action: a repository that runs the action from another workflow adds both. `spl`, built from the base, reads the head's git data and the report (S-010, S-021, S-022, S-024, S-046 AC5).
- `spl-security` builds `spl` from the base and reads copies of the head's files and CodeQL's SARIF output (S-043).
- `spl-verdict` fails unless `spl-gates` passed.

`spl check release` runs locally, on a working tree (S-045).

**Threats and what stops them.**
- *Editing a locked file:* the oracle gate (`src/gates/pr/locked.ts`, S-010, S-021) fails it unless the pull request has the approval label.
- *A pull request loosening its own config:* the gates use base ∪ head for protected paths and the smaller limit (`readConfig`).
- *Hiding tests from the runner:* the base's Vitest configuration and setup files are used, the report is judged (S-022, S-024), every literal test title must pass (S-046 AC5), and `spl check tests` names the locked test files that drop out when the head locks fewer than the merge base (S-054).
- *Changing what the judge trusts:* `spl check pr` names each changed `vitest.config.*`, setup file that the base's or the head's configuration lists, `.nvmrc`, and `oracle`, `limits` or `gates` key of `.sprint/workflow.yaml`, and fails without the label `judge-change-approved` (S-054). It reads the configurations of the merge base, the pull request's base and HEAD as text, never runs them, and accepts only one shape: imports of named bindings from `vitest/config`, then `export default defineConfig({ ... })` or `export default { ... }`, with plain identifier keys and values that are string literals without a backslash, numbers, `true`, `false`, `null`, lists and objects of these; comments anywhere; printable ASCII, tabs and LF only, with CR only before LF (a byte order mark, a lone CR or any non-ASCII character fails). A `root`, `alias`, `projects`, `workspace`, `__proto__`, `constructor` or `prototype` key, a key written twice, a setup key anywhere but directly under `test` (so `sequence.setupFiles` fails too), or an entry with `?`, `#` or a trailing `/`, outside the project, or not a regular file at exactly that path, fails too, and so does an `ident`, `filter` or `working-tree-encoding` attribute on the configuration or a listed setup file (checkout would write other bytes than the ones read), and a `package.json` named `vitest` or `vite` whose scope holds the configuration, a listed setup file or `action/` (Node would load that package's own files for the imports). Every file read to decide what the runner loads (the configuration, its setup files, those `package.json` files) and every file of `action/` gets the attribute check. Anything else, such as `import viteConfig from "./vite.config"`, a spread or a computed value, fails every pull request, label or not, until a maintainer pushes a configuration in the accepted shape to the base branch (or, for an attribute or a package name, fixes `.gitattributes` or `package.json` there).
- *Head code reaching tokens or the runner:* S-046's namespaces and read-only mounts, and the install filter (no git, folder or tarball specs, no conflict markers).
- *Workflow-command injection:* `printable` (S-043) breaks `::` and `##[` in the text it prints.
- *Vulnerable dependencies, leaked secrets, weak patterns:* `spl-security` (audit with an allowlist, secret scan of the diff and each commit, CodeQL at 7.0 and above).
- *Releases:* `spl check release` (S-045) requires a report with a sign-off and no open high or critical finding, with private findings reduced to id and severity.

**Residual risks and known limits.**
- The workflow comes from the pull request's merge ref, so a pull request can rewrite the jobs that judge it (S-022, S-024, #33).
- Test code runs in the process that writes the report: the report check stops only a lazy forgery.
- Labels are trusted from the event payload, and a re-run reuses that payload (#58).
- A pull request is judged by its merge base's config (#54). A stale `base.sha` runs an older trusted `spl` (#116).
- Exception records reach `main` through any pull request (#98).
- `spl-security` has known gaps: merge commits (#151), head names in third-party logs (#152), CodeQL waivers and trust in the lockfile (#153), and `printable` letting bidi characters through (#157).
- The release check reads Markdown as markdown-it does, not as GitHub renders it (#162), and cannot tell who signed off (#58).
- The locked-tests job turns unprivileged user namespaces on for S-028's tests, so the head can reach the kernel's namespace code.
- The findings of this sprint's security review are recorded privately (ADR 12).

## The Claude Code plugin, its hooks and the local CLI

**Assets.** The locked oracle (`oracle.protected_paths`) while a story is `in_progress`; the workflow state (`.sprint/workflow.yaml`, story status); the Definition of Done verdict at a stop and at `spl move`; the model and effort each plugin role runs on (`roles`, S-025); the ledger (`.sprint/ledger.jsonl`) and the sprint report built from it; and the templates and docs that adopting projects copy.

**Actors.** The writer session and its subagents control every file the user can write: the work tree, `.git`, `node_modules/` and `dist/`, the scripts the Definition of Done runs, their own transcripts, and which tool calls and agent types they use. The maintainer controls the environment (`SPRINTLOOP_MODEL_*`, user settings), the plugin's install source and the merge. The pinned Claude Code CLI decides when hooks run and what they receive. Reviewers and CI run outside the writer's session.

**Trust boundaries and entry points.** Claude Code runs `plugin/hooks/spl-hook.sh`, which finds `spl` from the project root (`node_modules/.bin/spl`, then `dist/cli.js`, then `PATH`; only from folders the current user or root own that neither their group nor others can write, and from absolute `PATH` entries only, S-061) and runs `spl hook pre-tool-use | post-tool-use | stop | session-end` with the hook's JSON on stdin. Hook output reaches the model as text. The hooks read story files, `workflow.yaml`, transcripts and git state, all writable by the writer.

**Threats and mitigations.** Edits that name a locked file, or `.git`, `.sprint/workflow.yaml` or a story's status, are denied before the call (S-008, shortened by S-047; `src/hooks/protect-oracle/policy.ts`). Writes the command text hides are reported after every call, failed or not, against HEAD, through a private git folder that ignores the repository's config, hooks, filters and attributes (S-047, `state.ts`). The Stop hook runs the Definition of Done, including the story's oracle check against its spec commit, and blocks the stop while it fails (S-009, S-014, `src/cli/hook.ts`). Agent calls to a plugin role get the role's model and effort as `updatedInput`, failing closed on an invalid `roles` or variable (S-025, `route.ts`). The SessionEnd hook appends one session line with token counts and the subagents' roles, bounding what it reads (S-014, S-025, `src/hooks/ledger/ledger.ts`). The launcher fails closed when `spl` is missing or crashes. The lock that holds against a hostile writer is CI: `spl-gates` and the isolated locked tests (S-010, S-022, S-046).

**Residual risks and known limits.** The hooks are not a sandbox: the code they run, the Definition of Done's scripts and Claude Code settings are writable by the writer, and the Stop hook stops blocking after 8 refusals or when it is killed or times out (plugin README, S-014). The after-call check compares with HEAD and trusts `.git`; moves of HEAD, ignored files, status or `protected_paths` changes by a script, and projects below the session folder are left to CI, the lock that holds against a hostile writer; git 2.41 or later is required; `:(glob)` pathspecs and the shell edge cases are follow-ups of S-047. The local gates run git with the repository's config (#99, #102) and read exception records from local refs (#103, #98). The ledger is self-reported (#170, #167, #81). Model routing is opt-in and every role defaults to `inherit`. Further local-gate gaps from the Sprint 5 security review are tracked privately until fixed.

## The evaluation harness

**Scope.** `spl bench` (`src/bench/`, `src/cli/bench.ts`), the agent's image (`bench/container/`), the records ledger's schema (`src/ledger/`) and `docs/bench/`, at c678262.

**Assets.**
- The study's records: `prepare.json`, each story's manifest, the copies of its result and transcripts, the records ledger, the start and boundary commits in `harness.git`, `results.jsonl`, and the summary built from them.
- The benchmark's unpublished holdout tests, reference solutions and `expected` block.
- The model API key.
- The benchmark host, where membership of the docker group is root.
- Each replica's time, disk and budget.

**Actors.**
- **The agent under test** (writer and rework runs). It controls:
  - its workspace and its own configuration folder, transcripts included;
  - what its CLI prints, since it can reach the CLI's standard output;
  - the requests it sends through the model API proxy.

  Code it writes runs later in the Definition of Done commands, in the reviewer's tool calls and in scoring.
- **The reviewer run.** The same model in a clean context. Its changes to the workspace are put back. It sets its own verdict.
- **The benchmark's author.** Trusted for the pilot, whose benchmark lives in the private `sprintloop-bench`. Its setup and tests run in containers, except under `check-reference`, which runs on the host.
- **The operator.** Runs `prepare`, `run`, `score` and `summary`, and holds the key. For the pilot, the key is a secret of that repository's GitHub Actions.
- **Other local users and host processes.** Out of scope under S-038's accepted limits.

**Trust boundaries and entry points.**
- **The agent's container** (S-030, S-038). It has four mounts: the workspace (read-write), the governance (read-only), its configuration folder (read-write) and `expect.json` (read-only). It also has its standard output, and an internal network whose only other member is the proxy.
- **The proxy** (`proxy.ts`). It forwards allowed Messages requests to one host and adds the key.
- **Host steps that read what the agent left:**
  - restore, and the commits in `harness.git`;
  - recording (S-036);
  - the review's copy, comparison and put-back (`review.ts`).
- **The scoring container** (S-034). It gets one checkout and one reports folder, with no network; the host reads one report.
- **Host-only commands:** `check-reference` (S-033), `score` without `--container`, `score --rework` and `summary`.

**Threats and mitigations.**
- **Escape or network access.** The container has no capabilities, cannot gain privilege, has a read-only root, a PID limit, and runs the image by its ID (`HARDENING`). The agent gets the internal network and a DNS server that nothing routes. Scoring gets `--network=none`.
- **Key theft.** The key reaches only the proxy, by name, and the agent holds a dummy (S-038 AC2). Definition of Done commands on the host get no key (`run.ts` `SECRETS`).
- **Outside knowledge through the API.** The proxy refuses:
  - other paths, absolute-form requests and CONNECT;
  - MCP servers and server tools;
  - sources the API would fetch.
- **Holdout and reference leaks.** Holdouts enter only scoring checkouts, which are built only once no container mounts the workspace. References stay in a private temporary folder.
- **Forged or corrupted records.**
  - Host steps follow no link and open no FIFO, and every read is bounded.
  - A manifest is validated before its ledger line is written, and ledger lines come from the output held in memory.
  - Changes made by the reviewer and the Definition of Done commands are compared and put back.
  - Scoring reports are read under S-034 AC3's rules.
- **Stalled replicas.** Time limits, removal of every container on every path, signal handlers, and the proxy's connection limit.

**Residual risks and known limits.**
- The agent can replace its CLI's result line, which carries the verdict and the usage, and can edit its own transcripts. A count of Stop hook errors proves nothing (run.md, Known limits).
- The agent's code is imported by the tests and can patch the test runner (E7, threats to validity).
- Through the proxy the agent can send any request the key allows, and calls made outside the CLI are not recorded (container.md, Limits).
- Each body can cost the proxy a lot of memory (#174).
- The host and its processes can reach the proxy (accepted in S-038's Notes).
- Known scoring gaps:
  - a test that exits 125 becomes an `error` line in the container;
  - `/tmp` and the container logs are unbounded;
  - the live check leaves the container's lines in the scored code's reach (#182).
- Scoring on the host leaves the replica, the benchmark folder and the scorer's environment in the agent's reach (format.md).
- The agent can disable or empty its own review (run.md), and rework counts are lost past git's limits (format.md).
- `check-reference` runs the benchmark's code on the host and collects the expected test ids there (#182).
- Disk and wall time are bounded per run, not per replica.

## Changes

- **Sprint 5** (2026-12-10): first version. New in this sprint: the isolated locked-tests job (S-046), the after-call oracle check (S-047), the `spl-security` job (S-043), the release check and pentest rules (S-045), model routing (S-025), and in the harness the model API proxy (S-038), scoring in a container (S-034), review rounds in the run (S-031), the reference check (S-033), rework (S-035) and the summary (S-032).
