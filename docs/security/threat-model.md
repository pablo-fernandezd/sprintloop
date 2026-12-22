# Threat model

What Sprintloop protects, from whom, where the boundaries are, what stops each threat today, and what is left. It is updated at every sprint review from Sprint 5 on, with what the sprint changed (ADR 12, level 3), and the sprint's security review checks it.

It was first written by hand at Sprint 5's review (the code at c678262) and updated at Sprint 6's review, each time from that review's three parts (CI and the judge, the plugin and its hooks, the evaluation harness). It describes the code at ecb6e55, the v0.2.0 release. From Sprint 7 on, the `sprint-security-review` skill runs the review, and the sprint's file records it ([sprint reviews](sprint-reviews.md), S-044).

What it leaves out: findings that are open and can be exploited on `main` or in a release, and every open high or critical one, are recorded privately until their fix merges, and join this file after that ([ADR 12](../adr/0012-security-on-every-pr-sprint-and-release.md), Disclosure). To report one, see [`SECURITY.md`](../../SECURITY.md). Testing follows the [rules of engagement](rules-of-engagement.md), and writers follow the [secure-coding rules](secure-coding.md).

## CI and the pull request judge

**Assets.**
- The merge verdict: `spl-verdict`, and the check runs the merger reads.
- The oracle: the locked files, and the configuration that decides which files are locked and how they run.
- The release verdict, from `spl check release`.
- Private findings and pentest reports.
- The runners' tokens: `GITHUB_TOKEN` with `contents: read`, and each run's artifact and cache token. No workflow that runs in this repository holds a secret.
- The pilot's model API key: a secret of the private benchmark repository, used by `bench/actions/spl-bench.yml` once a person copies that workflow there (S-052).

**Actors.**
- **A pull request author** (a stranger's fork, or a writer session using the maintainer's token) controls the head: code, tests outside the oracle, `package.json`, the lockfile, the merge ref's workflow files, commits, title and body; with write access, labels too.
- **The merger** (the orchestrator, under the maintainer's delegation) decides from the checks and the reviews; `main` has no branch protection (#33).
- **The maintainer** approves exceptions and judge changes, signs off pentests, owns both repositories' settings and holds the pilot's key.
- **The person running the pilot** starts each run and types the Sprintloop commit it installs.

**Boundaries and entry points.** `pull_request` events (opened, synchronize, reopened, labeled, unlabeled, edited) start five jobs:
- `check` runs the head with no isolation.
- `spl-locked-tests` installs the head without scripts, through the base's `registry-only.jq` (which accepts a lock entry only as the registry tarball of the package that its folder names, S-062), then runs its scripts, build and tests inside the base's `isolate-locked-tests.sh` (no network, sudo, Docker or runner files; S-046), and uploads one report. A later step, where no code of the head runs, publishes the report's SHA-256 as a job output (S-054). The steps that install the base (its runner file here, and the builds of `spl` in `spl-gates` and `spl-security`) refuse a base `.npmrc`, check the raw bytes of its `package.json` and `package-lock.json` for conflict markers and check both with its own `registry-only.jq`, install from the npm registry only, and then check that each tool in `node_modules/.bin` belongs to the package that declares it (S-062).
- `spl-gates` runs no code of the head. It judges only a report whose SHA-256 is the one `spl-locked-tests` published, and fails, naming both values, when they differ or the output is missing (S-054). The two steps of that check are in `ci.yml`, not in the action: a repository that runs the action from another workflow adds both. `spl`, built from the base, reads the head's git data and the report (S-010, S-021, S-022, S-024, S-046 AC5).
- `spl-security` builds `spl` from the base and reads copies of the head's files and CodeQL's SARIF output (S-043).
- `spl-verdict` fails unless `check`, `spl-gates` and `spl-security` all passed; a skipped or cancelled job is not a pass (S-067). `check` runs the head's own code, so its result is the head's to decide; the other two judge with the base's `spl`.

`spl check release` runs locally, on a working tree (S-045).

The pilot workflow starts only from `workflow_dispatch` in the benchmark repository. It checks every input before any checkout, gives the key to the two `spl bench run` steps and to the live check's proxy step only, and uploads records the harness wrote, as regular files (S-052, `docs/bench/pilot.md`).

**Threats and what stops them.**
- *Editing a locked file:* the oracle gate (`src/gates/pr/locked.ts`, S-010, S-021) fails it unless the pull request has the approval label. The Stop hook now reuses this code (S-053); CI's call to it is unchanged.
- *A pull request loosening its own config, or judged by rules that the base branch has since tightened:* `spl check pr` judges by the rules of the merge base, the event's `base.sha`, the base branch's current commit and HEAD together (`readConfig`): the union of their protected paths and the smallest of their limits. A `.sprint/workflow.yaml` that is there and not valid at any of them fails the oracle and size gates; a path pattern that is no `folder/**` fails the oracle gate only (S-068). `spl check tests` takes the union of `base.sha` and HEAD.
- *A file added to a story that the base branch locked after the pull request branched:* the oracle gate names it and fails without `oracle-change-approved`, when the story's files have history at `base.sha` or the base branch's current commit and none in what HEAD has of the base branch (S-068).
- *An exception record that reaches the base branch unseen:* `spl check pr` lists every file at or under `.sprint/exceptions/` that a pull request adds, changes, deletes or renames in its end state, and fails without the label `exception-approved` (S-068). It compares HEAD with each merge base with the base branch's current commit; with several, a record that HEAD holds as that commit does is no change. It does not check who set the label (#58 item 2).
- *Hiding tests from the runner:* the base's Vitest configuration and setup files are used, the report is judged (S-022, S-024), every literal test title must pass (S-046 AC5), and `spl check tests` names the locked test files that drop out when the head locks fewer than the merge base (S-054). It fails such a pull request whatever its labels, even when an approved exception covers the deletion.
- *Replacing the report from another job:* `spl-gates` judges only the report whose hash `spl-locked-tests` published (S-054).
- *Changing what the judge trusts:* `spl check pr` names each changed `vitest.config.*`, setup file that the base's or the head's configuration lists, `.nvmrc`, and `oracle`, `limits` or `gates` key of `.sprint/workflow.yaml`, and fails without the label `judge-change-approved` (S-054). It reads the configurations of the merge base, the pull request's base and HEAD as text, never runs them, and accepts only one shape: imports of named bindings from `vitest/config`, then `export default defineConfig({ ... })` or `export default { ... }`, with plain identifier keys and values that are string literals without a backslash, numbers, `true`, `false`, `null`, lists and objects of these; comments anywhere; printable ASCII, tabs and LF only, with CR only before LF (a byte order mark, a lone CR or any non-ASCII character fails). A `root`, `alias`, `projects`, `workspace`, `__proto__`, `constructor` or `prototype` key, a key written twice, a setup key anywhere but directly under `test` (so `sequence.setupFiles` fails too), or an entry with `?`, `#` or a trailing `/`, outside the project, or not a regular file at exactly that path, fails too, and so does an `ident`, `filter` or `working-tree-encoding` attribute on the configuration or a listed setup file (checkout would write other bytes than the ones read), and a `package.json` named `vitest` or `vite` whose scope holds the configuration, a listed setup file or `action/` (Node would load that package's own files for the imports). Every file read to decide what the runner loads (the configuration, its setup files, those `package.json` files) gets the attribute check. Anything else, such as `import viteConfig from "./vite.config"`, a spread or a computed value, fails every pull request, label or not, until a maintainer pushes a configuration in the accepted shape to the base branch (or, for an attribute or a package name, fixes `.gitattributes` or `package.json` there).
- *A lockfile that the install refuses, or a change to the pilot's files, that the merger does not see:* the `workflow` gate of `spl check pr` prints a notice, also as a `::warning` annotation, and what the notice finds never fails the gate (a git error does). For the test runner's packages it names each lock entry that the pull request adds, changes or removes (S-022). When HEAD has a lockfile, it names what `registry-only.jq` refuses there, with the rule, and says that the install refuses it: an entry, the lockfile as a whole, or `package.json` (S-062, S-066). A unit test runs the filter and the notice's copy of its rules on the same files. The notice lists about 1 MB of refused entries and the first 20 keys or specs of each kind in an entry, and counts the rest. Refusals that have no name in it include: a lockfile with no `package.json` next to it; a `lockfileVersion` that JavaScript rounds to 3 and jq does not; and, where jq is older than 1.8, a value nested between 256 and 10,000 levels deep (the CI runner has jq 1.8, whose limit the copy uses). It also names each file added, changed, deleted or renamed under `bench/actions/` and `bench/container/`, which run with the pilot's key (S-066).
- *Head code reaching tokens or the runner:* S-046's namespaces and read-only mounts, and the install filter.
- *Workflow-command injection:* the messages of every `spl` command go through `printable` (S-043, S-088), which breaks `::` and `##[`, but for the outputs that [secure-coding rule 2](secure-coding.md) lists; `spl check pr` and `spl check tests` escape every line break and break `##[` too (S-069). All of them show control and format characters and the separators U+2028 and U+2029 replaced or escaped.
- *Vulnerable dependencies, leaked secrets, weak patterns:* `spl-security` (audit with an allowlist, secret scan of the diff and each commit, CodeQL at 7.0 and above).
- *Releases:* `spl check release` (S-045) requires a report with a sign-off and no open high or critical finding, with private findings reduced to id and severity.
- *Misuse of the pilot's key:* the pilot workflow starts only from `workflow_dispatch`; no `run:` script holds an expression; the key reaches the proxy's container by name only (S-038); `docs/bench/pilot.md` asks for an environment limited to the default branch where the plan allows it, and otherwise a repository secret.

**Residual risks and known limits.**
- The workflow comes from the pull request's merge ref, so a pull request can rewrite the jobs that judge it (S-022, S-024, #33).
- Test code runs in the process that writes the report: the hash proves which job wrote the report, not that it is honest.
- Labels are trusted from the event payload, and a re-run reuses that payload (#58).
- The base branch's current commit is the one that `refs/remotes/origin/<base.ref>` names in the job's clone, at the time of the run; without that ref `base.sha` stands for it, and the output does not say that the ref is missing. A run that ended before the base branch moved is not judged again, so the merger looks at when the checks ran (S-068).
- GitHub's `base.sha` can be older than the base branch: in 90 runs of this repository read on 2026-12-22 it was never newer than the merge base. A stale `base.sha` runs an older trusted `spl` (#116), and `spl check tests` takes its rules from it.
- `spl-security` has known gaps: merge commits (#151), head names in third-party logs (#152), and CodeQL waivers and trust in the lockfile (#153).
- The release check reads Markdown as markdown-it does, not as GitHub renders it (#162), and cannot tell who signed off.
- Further open items of the judge: #191 and #220. Further CI gaps from the Sprint 5 and Sprint 6 security reviews are tracked privately until fixed.
- The locked-tests job turns unprivileged user namespaces on for S-028's tests, so the head can reach the kernel's namespace code.
- Any code on a pilot job's runner host can read the key (the runner user has passwordless sudo, and the runner holds the job's secrets), so the typed commit and the image it builds are inside the key's boundary. The commit is not checked against `main`, and the image's npm dependencies are not pinned (#229). Who can start a run or read the key depends on the benchmark repository's write access and settings. No runner enforces the budget's cap.

## The Claude Code plugin, its hooks and the local CLI

**Assets.** The locked oracle while a story is `in_progress`; the workflow state (`workflow.yaml`, story status); the Definition of Done verdict at a stop and at `spl move`; each plugin role's model and effort (S-025); the ledger and the sprint report built from it; the user's account, which runs every hook and every Definition of Done command; and the templates and docs that adopting projects copy.

**Actors.**
- **The writer session and its subagents** control every file the user can write (the work tree and its worktrees, `.git` and its refs, `node_modules/`, `dist/`, the Definition of Done's scripts, their own transcripts), the folder they work in (the hook input's `cwd`), and which tools and agent types they use.
- **The maintainer** controls the environment (`PATH`, `SPRINTLOOP_MODEL_*`, user settings), the plugin's install source and scope, and the merge.
- **A repository's committed content** (a clone, or a pull request's head checked out for review) controls what `spl` reads and writes there, links included.
- **Other users of a shared machine** control the folders they own or can write, such as `/tmp` (S-061).
- **The pinned Claude Code CLI** decides when hooks run and what they receive. Reviewers and CI run outside the writer's session.

**Trust boundaries and entry points.** Claude Code runs `plugin/hooks/spl-hook.sh` on PreToolUse, PostToolUse, PostToolUseFailure, Stop and SessionEnd. The launcher keeps only the absolute `PATH` entries, walks up from the physical path of `$CLAUDE_PROJECT_DIR` to the nearest `.sprint/`, and runs that project's `spl` (`node_modules/.bin/spl`, then `dist/cli.js`) only when every folder on the way, the root and its `.sprint/` are owned by the user or root and writable by neither others nor their group, unless that is the user's private group (`getent` lists nobody else in it, S-074), and the folders above the root and what leads to the `spl` file pass as well (S-075); otherwise it says so on stderr and runs `spl` from `PATH`, and it fails closed when there is none or it crashes (S-061). `spl hook <event>` reads the hook's JSON on stdin and inherits the filtered `PATH`; its output reaches the model as text. The Stop hook runs the Definition of Done of the projects at the input's `cwd`, at `$CLAUDE_PROJECT_DIR` (S-053) and at the top of the `cwd`'s git checkout (S-085). The skills start `spl` from the session's `PATH`. `spl move` and `spl sync` rewrite story files, and the hooks and the CLI append to the ledger. The hooks read story files, `workflow.yaml`, transcripts and git state, all writable by the writer.

**Threats and mitigations.**
- Edits that name a locked file, `.git`, `workflow.yaml` or a story's status are denied before the call, also when the path named is a link to one of them (S-008, S-047, S-078, `src/hooks/protect-oracle/policy.ts`). Writes the command text hides are reported after every call, failed or not, against HEAD, through a private git folder that ignores the repository's config, hooks, filters and attributes (S-047, `state.ts`).
- The Stop hook blocks the stop while the Definition of Done fails in the nearest project at or above the input's `cwd` (a worktree included), in `$CLAUDE_PROJECT_DIR`'s or in the one at the top of the `cwd`'s git checkout, or while the branch changed another story's locked file since its merge base with the default branch, unless a strengthen commit or an approved exception covers it (S-009, S-014, S-053, S-085, `src/gates/dod/branch.ts`).
- The launcher runs a project's own Sprintloop only when the folders it walks, the root and its `.sprint/` pass its owner, mode and private-group test, and it drops relative `PATH` entries, so `spl` and `node` never start from the working folder (S-061). It asks the same of the folders above the root (a sticky one that the user or root owns passes) and above a `.sprint` link's target, of a `node_modules/` above the root, and of each folder and link that leads to the `spl` file, and of that file; `hooks.json` starts it with `/bin/sh` (S-075).
- `spl move` writes a story only through a file it creates exclusively under a random name, refuses links at any level below the project root and hard links on the story's path, and checks again before the rename. It creates, renames and removes the new file from inside the folder it checked, held open, and before the create and the rename it compares the place the system gives for that folder with the story's own place under the real project root. When it cannot go back to the caller's working folder, it ends in `/`. `spl sync`'s write-back shares this write (`replaceFile`) (S-060, S-072, `src/files/replace.ts`).
- Model routing fails closed on an invalid `roles` or variable (S-025, `route.ts`). The SessionEnd hook bounds what it reads (S-014, S-025, S-076, `src/hooks/ledger/ledger.ts`), and a ledger write does not follow a `.sprint` link (S-076, `src/ledger/file.ts`).
- The lock that holds against a hostile writer is CI: `spl-gates` and the isolated locked tests (S-010, S-022, S-046).

**Residual risks and known limits.**
- The hooks are not a sandbox: the code they run, the Definition of Done's scripts and Claude Code settings are writable by the writer, and the Stop hook stops blocking after 8 refusals or when it is killed or times out (plugin README, S-014).
- The after-call check compares with HEAD and trusts `.git`. A move of HEAD and ignored files are left to the Stop hook and CI, a status or `protected_paths` change by a script silences both oracle hooks, and projects below the session folder are not checked after the call (plugin README). It needs git 2.41 or later. Other open edge cases of the oracle hooks: #192 and #193. The local gates run git with the repository's config (#99, #102) and read exception records from local refs (#103, #98).
- The launcher does not check the modules that `spl` loads from below `node_modules/`, the files in `.sprint/` or Node itself, checks once before it starts `spl`, and trusts what `getent` lists as a group's members (S-075). The skills start `spl`, `cat` and `date` by bare name from the session's `PATH` (plugin README).
- `spl move` holds the story's folder from the check just before it creates the new file: another real folder put in the story's place earlier, while the gates run for example, is the one checked and written. A folder replaced after the last check, just before the rename, keeps the write in the folder that was checked, and the move still reports success. A crash between the create and the rename leaves the new file, named `<story file>.<random>.spl-move`. Without `/proc/self/fd` (macOS, Windows), a folder that is moved during the write makes the move fail, and the new file can stay in the moved folder (S-072).
- A ledger write checks that `.sprint` is not a link and then opens the file by path, so a `.sprint` replaced between the two is not seen (S-076).
- The ceremonies (`plan-sprint`, `standup`, `retro`) read writer-written sprint files, stories and the ledger in the main session, which holds Bash and `gh` (S-055).
- The ledger is self-reported (#170, #81). Model routing is opt-in and every role defaults to `inherit`.
- Further local-gate gaps from the Sprint 5 and Sprint 6 security reviews are tracked privately until fixed.

## The evaluation harness

**Scope.** `spl bench` (`src/bench/`, `src/cli/bench.ts`), the agent's image (`bench/container/`), the records ledger's schema (`src/ledger/`), `docs/bench/`, and the steps of `bench/actions/spl-bench.yml` that run `spl bench`, at ecb6e55.

**Assets.**
- The study's records: `prepare.json`, each story's manifest, the copies of its result and transcripts, the records ledger, the start and boundary commits in `harness.git`, `results.jsonl`, the summary built from them, and the pilot's artifact.
- The benchmark's unpublished holdout tests, reference solutions and `expected` block.
- The model API key and the pilot's budget.
- The benchmark host, where membership of the docker group is root. For the pilot it is a GitHub-hosted runner whose user has passwordless sudo and is in the docker group.
- Each replica's time and disk.

**Actors.**
- **The agent under test** (writer and rework runs) controls its workspace, its own configuration folder (transcripts included), what its CLI prints, and the requests it sends through the model API proxy. Code it writes runs later in the Definition of Done commands, in the reviewer's tool calls and in scoring.
- **The reviewer run**: the same model in a clean context. Its changes to the workspace are put back. It sets its own verdict.
- **The benchmark's author**: trusted for the pilot, whose benchmark lives in the private `sprintloop-bench`. Its setup and tests run in containers, except under `check-reference`, which runs on the host.
- **The operator** runs `prepare`, `run`, `score` and `summary`, or for the pilot starts the workflow and chooses the Sprintloop commit, and checks the budget. For the pilot the key is a secret of the benchmark repository (`docs/bench/pilot.md`).
- **Other local users and host processes**: out of scope under S-038's accepted limits.

**Trust boundaries and entry points.**
- **The agent's container** (S-030, S-038). Its workspace and configuration folder are read-write, the governance and `expect.json` read-only, and its internal network's only other member is the proxy. The image is Node 22 on Debian trixie, pinned by digest, and its build stops on a git older than 2.41 (S-059).
- **The proxy** (`proxy.ts`). It adds the key and forwards allowed Messages requests for the study's model to one host (S-049).
- **Host steps that read what the agent left:** restore, the commits in `harness.git`, recording (S-036), and the review's copy, comparison and put-back (`review.ts`).
- **The scoring container** (S-034): one checkout and one reports folder, with no network; the host reads one report. It is the only place where scoring runs the tests of a replica prepared with `--container` (S-048).
- **Host-only commands:** `check-reference` (S-033), `score --rework`, `summary`, and host scoring, which is for replicas prepared without `--container` only.

**Threats and mitigations.**
- **Escape or network access.** The containers have no capabilities, cannot gain privilege, have a read-only root and a PID limit (`HARDENING`), and run the image by its ID with `--pull=never` (`container.ts`). The agent gets the internal network and a DNS server that nothing routes. Scoring runs with `--network=none`.
- **Key theft.** Of the containers, only the proxy's receives the key, by name, and the agent holds a dummy (S-038 AC2). Definition of Done commands on the host get no key (`run.ts` `SECRETS`), and the workflow gives the key to three steps.
- **Outside knowledge or another model.** The proxy refuses other paths, absolute-form requests, CONNECT, MCP servers, server tools, sources the API would fetch, and any `model` other than the study's (S-049). `summary --model` lists the lines that name another model.
- **The agent's code on the host.** `score` refuses a replica prepared with `--container` unless `--container` is given, deciding from `prepare.json` before any checkout, and `summary` lists such a replica's lines scored on the host (S-048).
- **Holdout and reference leaks.** Holdouts enter only scoring checkouts, built once no container mounts the workspace. References stay in a private temporary folder.
- **Forged or corrupted records.** A manifest is validated before its ledger line is written, and ledger lines come from the output held in memory. Changes made by the reviewer and the Definition of Done commands are compared and put back. Scoring reports are read under S-034 AC3's rules. Links in `deps` are kept only when they were recorded and resolve inside it (S-051).
- **Unfair cost or time.** Every run counts in a story's cost (S-050). Each review-round command stops at the Stop hook's timeout (S-050). Time limits, removal of every container on every path, signal handlers and the proxy's connection limit end stalled runs.

**Residual risks and known limits.**
- The agent can replace its CLI's result line, which carries the verdict and the usage, and can edit its own transcripts; code the reviewer runs can replace the reviewer's line. A count of Stop hook errors proves nothing (run.md, Known limits).
- The agent's code is imported by the tests and can patch the test runner (E7, threats to validity).
- Through the proxy the agent can send any request for the study's model that the key allows, and calls made outside the CLI are not recorded (container.md, Limits).
- Each body can cost the proxy a lot of memory (#174). The host and its processes can reach the proxy (accepted in S-038's Notes).
- Some governance reads follow links, and the `deps` walk guards only the last name of each path (#227, #221).
- `summary --model` reads only the writer's first run (#224).
- The image's npm dependencies are not pinned, and git is checked before the image's installs (#229, #236).
- Known scoring gaps: a test that exits 125 becomes an `error` line in the container; `/tmp` and the container logs are unbounded; the live check leaves the container's lines in the scored code's reach (#182).
- Scoring on the host leaves the replica, the benchmark folder and the scorer's environment in the agent's reach (format.md).
- The agent can disable or empty its own review (run.md), and rework counts are lost past git's limits (format.md).
- `check-reference` runs the benchmark's code on the host and collects the expected test ids there (S-033).
- Disk and wall time are bounded per run, not per replica, and a story can outlast the pilot's run step (pilot.md). The commit the pilot installs is not checked against `main` (#229).
- Further harness gaps from the Sprint 5 and Sprint 6 security reviews are tracked privately until fixed.

## Changes

- **Sprint 6** (2026-12-13): described the code at ecb6e55 (v0.2.0). CI: the report's hash job output, the `judge-change-approved` gate and the dropped-file check (S-054), the gate code the Stop hook shares (S-053), and the pilot workflow and its key (S-052); the `check` job can no longer replace the report. Plugin and CLI: repository content and other local users as actors, the launcher's folder and `PATH` rules (S-061), the Stop hook's checkout and other stories' locked files (S-053), `spl move`'s exclusive write (S-060) and the ceremonies' own reading (S-055). Harness: scoring of container replicas only in containers (S-048), the study's model at the proxy and in the summary (S-049), every run in a story's cost (S-050), npm's links in `deps` (S-051), the pilot workflow (S-052) and the trixie image (S-059); the claim that every host read refuses links and FIFOs was corrected.
- **Sprint 5** (2026-12-10): first version. New in this sprint: the isolated locked-tests job (S-046), the after-call oracle check (S-047), the `spl-security` job (S-043), the release check and pentest rules (S-045), model routing (S-025), and in the harness the model API proxy (S-038), scoring in a container (S-034), review rounds in the run (S-031), the reference check (S-033), rework (S-035) and the summary (S-032).
