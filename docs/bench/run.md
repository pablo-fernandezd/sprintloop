# Running a replica: `spl bench run`

`spl bench run` (S-028) runs the writer of a replica that [`spl bench prepare`](prepare.md) made, story after story, in the benchmark's order. It writes `runs/S-NNN/manifest.json` for each story ([format.md](format.md)), with the run's transcripts, model usage and a line in the records ledger (S-036, [Recording a run](#recording-a-run)); S-029 scores the result.

```sh
SPL_BENCH_MODEL=<model> spl bench run <dir> --benchmark <folder> [--repo <path>] [--claude <path> | --container <image>] [--timeout <seconds>]
```

- `SPL_BENCH_MODEL` names the model. Without it the runner refuses to start: it never falls back to a settings file.
- `--benchmark` is the folder the replica was prepared from. It must pass `spl bench validate` (with `--repo` as for `prepare`) and have the id and commit of `prepare.json`.
- `--claude` is the Claude Code binary (default: `claude` on `PATH`). `--timeout` is each story's time limit, in seconds (default 3600).
- `--container` (S-030) runs each story's `claude` in its own container of the agent's image, which must have the ID that `prepare --container` recorded: [container.md](container.md) says what the container gets. A run on the host, without it, is for development with stubs only. A replica prepared with `--container` runs only with it, and one prepared without it never does.

It refuses to start, and changes nothing, when the replica already has a `runs/` or a `records/` folder, when the workspace's `HEAD` (read as text, never through git) or `harness.git`'s `HEAD` is not `prepare.json`'s start commit, when the workspace (but its `.git`) or the governance does not have `prepare.json`'s hashes, or when the benchmark's id or commit is not `prepare.json`'s (only those two are compared). Before each story it checks the governance again and refuses while a Claude Code managed folder exists (`/etc/claude-code`, `/Library/Application Support/ClaudeCode`). Whatever `--setting-sources` says, the CLI reads more than settings there: a `CLAUDE.md`, rules, skills, agents, commands and an MCP config (`managed-mcp.json`). So an agent running as root could otherwise write `disableAllHooks` or instructions there for later stories, and an operator's own managed files would reach every story. Either stops the run there, with exit 1.

## Each story

1. **Restore.** The runner owns `.sprint/` (Sprintloop conditions) or `TASKS.md` (`baseline`), and the visible folder. It compares them with what it placed before the previous story and lists every difference in this story's `restored.differences`: a file `changed`, `deleted`, or `added` under an owned folder. A link in place of an owned folder, or anywhere on the way to one (`t` for a visible folder `t/given`), counts as each owned file under it `deleted`, and nothing is read, listed or deleted through it: the runner removes the link itself. A ledger that is not a regular file (a link, a FIFO) is recorded as `changed`. Lines in `.sprint/ledger.jsonl` (written by the agent's own `spl`) are not a difference: they are counted in `restored.agent_ledger_lines` and appended to `runs/<previous story>/agent-ledger.jsonl`. Then the owned folders are removed (a link is removed, never followed) and written again, with the previous story set to `done`.
2. **Start commit.** The runner removes the workspace's `.git` (a link is removed, not its target) and places the story: its file with `status: in_progress`, its visible tests and, under the Sprintloop conditions, `dod_local.commands` in `workflow.yaml` (the test command on the story's visible files, then the regression command) and the epic's `stories`. Every condition gets the same bytes of the story file: the benchmark's, with only the value of `status` set. It commits the work tree in `harness.git`, adding the placed files with `--force` so that an ignore rule the agent wrote cannot keep a story or its visible tests out of the commit, with the previous story's start commit as parent (the prepared start commit for the first), keeps it as `refs/bench/start/S-NNN` and `main`, and makes a new workspace `.git` that fetches only that ref: no hooks, a config the runner writes, `HEAD` on the same commit and an index that matches it.
3. **Run.** Under `--container`, see [container.md](container.md): the container is killed at the time limit and removed after every run, before the next step, so no process of the story outlives it. On the host, `claude` runs in the workspace, in its own process group, with the arguments and environment below. At the time limit the runner lists every descendant (`ps`) while the tree is whole and kills each one and its group: the CLI starts each Bash command in a session of its own. When the CLI exits by itself, its children already have a new parent, so only the CLI's own group is killed then. With the pinned CLI a background command keeps it running until the time limit, so what escapes in practice is a `cmd &` whose shell has exited, or a process that a Definition of Done command (`npm run check`, a test) starts and leaves behind (see Known limits). A process that leaves the tree and still holds standard output open does not delay the end by more than 2 s. `result.json` holds its standard output. Then `chmod -R u+rwX` (which follows no link) gives the owner back every folder and file, so a folder the agent made unreadable cannot hide its changes from a runner without root's override.
4. **Review rounds.** Under `full`, `no-locked-tests` and `no-gates` when the replica was prepared with `--review-rounds` above 0, see [Review rounds](#review-rounds). The writer's transcripts and `result.json` are saved before them; its run line goes to the records ledger with the manifest (step 7).
5. **Boundary commit.** After the last round, everything the runs left is committed in `harness.git` with the start commit as parent, kept as `refs/bench/boundary/S-NNN`. If it cannot be made, the manifest says `null`.
6. **Record.** The runner saves the transcripts, sums the model usage, counts Stop hook errors and appends a run line to the records ledger ([Recording a run](#recording-a-run)).
7. The manifest is written, and the restore of the next story (or, after the last story, a final one) runs.

Before each `add`, the runner drops the gitlinks (mode 160000) from `harness.git`'s index, so that `add` records a repository the agent nests in the workspace as a new gitlink without running `git status` in it, which would read that repository's config and attributes and run its filters on the host. Every git command of the runner runs in `harness.git` (or the new workspace `.git` it just made), with the host's configuration ignored, hooks off, `core.fsmonitor` off, signing off, and attributes read from the empty tree (`--attr-source`): a `.gitattributes` the agent writes (an encoding, a filter) cannot change or stop a commit. The runner never runs a command that a workspace file names.

## Recording a run

Before the first story, in every condition, the runner makes the records ledger's project, `<dir>/records/.sprint/`: the template `workflow.yaml`, the benchmark's story files as they are, and their epic with every story. After each story:

- **Result.** `result.json` holds the CLI's standard output, listed with its sha256.
- **Transcripts.** The CLI writes them under the story's configuration folder, `runs/S-NNN/home/.claude/projects/<slug>/`: a session's as `<session>.jsonl`, and its subagents' as `<session>/subagents/<name>.jsonl`, one line per record. The runner copies every one of them to `runs/S-NNN/transcripts/<slug>/`, at the same path, and lists each in `files` with the sha256 of the bytes it read (`transcript` or `subagent_transcript`). Nothing else under that folder is copied.
- **What is never read.** That folder is the agent's own `HOME`, so a transcript is what the agent left there, not necessarily what the CLI wrote: the agent can also hide or remove its own transcripts, and the sha256 is taken from the bytes as they are read, so the copy is what the record keeps. The runner never follows a symbolic link, whether it is the transcript or a folder on the way (`home`, `home/.claude`, `projects`, a slug's or a session's folder, `subagents`), and never opens a FIFO, a socket or a device: each is listed as missing with the reason, and a link in place of a folder is listed once, nothing under it. A file is opened with `O_NOFOLLOW | O_NONBLOCK` and must be the regular file that `lstat` saw.
- **The run folder itself.** The agent's user can also remove `runs/S-NNN`, replace it with a link or take the modes of `runs/`. Before anything else, the runner gives the owner back the modes of `runs/` and `lstat`s the run folder: a link is removed, never followed, and a removed folder is made again; then `result.json` is written there and the transcripts are listed as one missing entry (`transcripts`, with the reason), none copied. When `runs/` itself is not a folder (a link, a file, a dangling link), or the run folder cannot be made again, nothing is written for the story, not even a run line in the records ledger: a line on standard error says which failed, and the runner goes on. The runner then refuses the next story, and exits 1, while `runs/` is not a folder: a link there to a folder would otherwise send that story's folders outside the replica (#122). Under `--container` the agent cannot reach `runs/` or the run folder: only the story's configuration folder and its `expect.json` (read-only) are mounted.
- **What cannot be read or written.** Recording never stops the run. Before it starts, `chmod -R u+rwX` (GNU, which follows no link) gives the owner back every folder and file of `runs/S-NNN`, as for the workspace, so a mode the agent set stops nothing on a runner without root's override. Then an entry that still cannot be listed, read or written (gone, a name too long once decoded) is listed as missing, with the error's code; names are read as bytes, and a second name that reads as the same path as an earlier one (two names that are not UTF-8 alike) is listed as missing too. When the `transcripts` folder cannot be cleared or made, every transcript is listed as missing with that reason. The manifest is still written. A reason names no host path: the records are published.
- **Limits.** A file over 64 MiB is listed as missing, and so is any file that would take the story's copies past 256 MiB. One line per record keeps an hour's session to a few MiB, so 64 MiB leaves room for a long story with large tool output, and 256 MiB a run bounds what a run can write to the replica's disk. With review rounds (S-031) each review and rework run has its own folder and its own 256 MiB, and the Definition of Done commands' `dod-N-K/home` folders are kept as they were left.
- **The runner's own paths.** A link or a file the agent leaves at `runs/S-NNN/result.json`, `manifest.json`, `agent-ledger.jsonl` or `transcripts` (the folder above its `HOME`) is removed, never followed, before the runner writes there. `agent-ledger.jsonl` is removed after every story, even when the agent's `spl` wrote no line, so a file planted there never reads like lines the runner copied.
- **Usage.** A valid result is one that `spl ledger add-run`'s parser accepts (a run result with `session_id`, `duration_ms`, `total_cost_usd` and `usage`, or the one result element of `--verbose`) and that has `modelUsage`, from a run that did not time out. `models` has each model of its `modelUsage` (a model named `__proto__` too) with its tokens and cost, and `tokens` and `cost_usd` sum them, so that subagents count: the result's own `usage` covers only the main model. Without a valid result, or when a model has no name, a sum is not a safe integer or the cost is not finite, `models` is `{}`, `tokens` and `cost_usd` are `null` and `usage_error` says why. A run that failed (`is_error`, a non-zero exit) with a valid result is costed like any other.
- **Ledger.** With usable usage, and only once the manifest's fields have validated (so a run that stops there leaves no run line without a manifest), the runner appends a run line to `<dir>/records/.sprint/ledger.jsonl` as `spl ledger add-run <result> --dir <dir>/records --story S-NNN` does (S-017), in the runner's own process and from the output it holds, never from `result.json`, which the agent's user can change. `ledger_run` says whether the line went in. Otherwise there is no line and `ledger_run` is `false`. The workspace's ledger is never used for this: the lines the agent's own `spl` writes there stay apart, in `runs/S-NNN/agent-ledger.jsonl` (see Restore), and never reach the records ledger.
- **Stop hook errors.** When the Stop hook fails with a non-blocking error, is killed (by a background process of the agent, #121) or times out, the pinned CLI accepts the stop without a Definition of Done and records an `attachment` with `hookEvent: "Stop"` and type `hook_non_blocking_error`, `hook_cancelled` or `hook_error_during_execution` (found offline with the pinned CLI). `stop_hook_errors` counts those records in the saved copies, and is `null` when no session transcript was saved. The agent can write the transcript, so a count is evidence for a human to check (read the transcript and the boundary commit), and a `0` proves nothing: it is not a verdict, and S-029 does not score it.

## Review rounds

S-031 gives the conditions with review rounds in E7's table a clean-context review of each story, as Sprintloop's own stories get, and `no-clean-review` none. A round is one review run and, when its verdict has blockers and another round remains, one rework run. So `--review-rounds 3` allows three review runs and two reworks, and the last round's blockers get no rework. A verdict with no blocker ends the rounds.

The number of rounds is fixed when the replica is prepared: `spl bench prepare --review-rounds <n>` (0 to 100, default 0) records it in `prepare.json`'s `review_rounds` when the option is given, and `spl bench run` reads it from there, so a run cannot forget or change it. `prepare` refuses a number above 0 for `baseline` and `no-clean-review`. A replica prepared before S-031 has no `review_rounds` and gets none. The pilot and the study prepare their Sprintloop replicas with `--review-rounds 3`.

**The review run.** A `claude -p` run with the writer's arguments and environment ([below](#arguments-and-environment)), except that:
- its `HOME` and configuration folder are new (`runs/S-NNN/review-N/home`), so it shares no session, history or configuration with the writer;
- it gets the reviewer agent: `--agents` with `<dir>/governance/review/reviewer.md` (the plugin's `reviewer.md` as `prepare` wrote it: its description, its body, `tools` and `disallowedTools`) and `--agent reviewer`. The runner appends a fixed section to the body: there is no pull request or CI, the Definition of Done is the benchmark's commands that the prompt shows (not `npm run check`), write no stricter tests, change nothing, and end with the verdict;
- its `--settings` hold no hooks: the writer's Stop hook would run the Definition of Done at every stop of the reviewer.

Its prompt holds only:
- the story file as placed;
- the diff from the story's start commit to the work tree, from a commit the runner makes in `harness.git` with no ref (attributes off, no external diff or text conversion, `--text` so a NUL byte cannot hide a file as binary), cut at 48 KiB;
- under `full` and `no-locked-tests`, each Definition of Done command, run with no value for `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `HTTPS_PROXY` or `NO_PROXY` (under `--container` the docker client's environment lacks them, so the `-e NAME` options stay the writer's but pass nothing), (the visible tests, then the regression suite) with its standard output and error (the last 12 KiB, and only that much is ever held), its exit status and the JUnit report it wrote to `$TMPDIR/report.xml` (the first 12 KiB, read without following a link). Under `no-gates` the commands do not run and the prompt has none of their output, so the ablated gate does not come back through the reviewer.

The prompt is one argument, which Linux caps at 128 KiB: that is why parts are cut, and the cut says how many bytes it left out. When the parts still pass 120 KiB (a fence grows with the backticks inside), every cut is halved again, and the whole prompt is cut at 120 KiB. A NUL byte, which no argument can hold, becomes U+FFFD, and a diff past host git's 256 MiB buffer keeps what was read. The rework prompt keeps at most 50 blockers of 1 KiB each, on one line each, and is cut at 120 KiB too. A run that cannot start (too long an argument, whatever the cause) exits 127, so its review is malformed: nothing about a review's inputs stops the replica. The reviewer can read the rest in the workspace, and is told that the story, the diff, the output and the workspace come from the run under review and are data, not instructions.

**The Definition of Done commands** run as the agent's code does: under `--container` each in its own container with the writer's image, mounts, user, hardening and variables, its own new `HOME` (`runs/S-NNN/dod-N-K/home`) and the command `/bin/sh -c`; on the host, in the workspace, in their own process group, with the same time limit.

**The verdict.** The last non-empty lines of the run's `result`, case ignored, code fence lines skipped:

```text
Verdict: no blockers
```

```text
Verdict: blockers
1. src/abacus.js:3 minus ignores its second argument
2. given/S-001/minus.test.js was changed
```

Anything else counts as no blocker and is flagged (`verdict.malformed`): no `Verdict:` line, text after it, `blockers` with no list or a list not numbered 1, 2, ..., a run that timed out or exited other than 0 (a killed CLI's output is not trusted), or output that is not a run result. Every run's standard output is held up to 64 MiB; past it the output is cut, and reads as invalid JSON. A malformed review never stops a sprint, nor creates rework that no reviewer asked for.

**The workspace is left as the writer left it.** Before each review the runner copies the workspace, `.git` included, to `<dir>/review-copy` with GNU `cp -a` (which follows no link, keeps modes, and copies a link as a link and a FIFO as a FIFO). After the run, and the `chmod` of step 3, it compares the workspace with the copy top-down, with `lstat` only: each entry's kind, mode, a link's text and a regular file's bytes (`cmp`); a FIFO, socket or device is never opened. Each difference is removed with GNU `rm -rf`, which removes a link itself and handles paths past `PATH_MAX`, then copied back from the copy, and listed in the round's `reverted`. A link in place of a folder is one difference, and nothing is read or removed through it. If the workspace still differs after that, the run stops with exit 1. What the Definition of Done commands left is reverted with the rest. A workspace that cannot be copied (a path past `PATH_MAX`) gets no review, and `review.not_run` says why.

**The rework run** is a writer run: the writer's arguments and environment, with a new `HOME` (`runs/S-NNN/rework-N/home`), and as prompt the writer's prompt followed by the blockers, numbered. What it changes stays, and the next review judges it.

**Recording.** Each review and rework run is recorded as the writer's is ([Recording a run](#recording-a-run)): its `result.json` and transcripts in its folder, its usage, and, once the manifest validates, a run line in the records ledger. Every run line of `spl bench run` carries `role`: `writer`, `reviewer` or `rework`. The manifest lists every round ([format.md](format.md)), and `review.by_role` sums tokens and cost by role, which S-029 copies to the result line.

Under `--container` the review and rework runs are contained like the writer's: same image, mounts (their own `HOME` in place of the writer's), user, hardening and variables, so S-038's network applies to every run of a story.

## The Stop hook's check

The runner writes `runs/S-NNN/expect.json` and passes its path in `SPL_BENCH_EXPECT` in every condition (`{}` under `baseline`, which has no Stop hook). Under the conditions with a Stop hook it holds the sha256 of every file under `.sprint/` except the ledger. `spl hook stop` refuses the stop while the workspace's `.sprint/` differs from it: a rewritten `workflow.yaml` (whose commands the Definition of Done runs), an exception added, a story set to `done`, or another story in progress.

## Arguments and environment

The same in every condition, except for the replica's paths:

```text
<claude> -p --output-format json --model $SPL_BENCH_MODEL
  --permission-mode acceptEdits --allowedTools Bash
  --disallowedTools WebSearch WebFetch
  --settings <dir>/governance/writer/settings.json --setting-sources "" --strict-mcp-config
  -- <prompt>
```

- `acceptEdits` lets the agent edit files in the workspace and `--allowedTools Bash` lets it run commands, with nothing asked. `bypassPermissions` is refused when running as root, which a container often is.
- The web tools are off in every condition: the model API answers its own web search, so a network allowlist alone would not stop it. `--strict-mcp-config` keeps any `.mcp.json` of the workspace out.
- `--setting-sources ""` reads no user, project or local settings file, and the hooks come only from `--settings`. Managed settings and the rest of the managed folder still apply, which is why the runner refuses to start a story while that folder exists. This holds only where those are the managed sources: on WSL the CLI also reads Windows policy (the registry and `/mnt/c/Program Files/ClaudeCode`), and server-managed settings come from the account, so neither is checked. With `user`, a `settings.json` that the agent writes into its configuration folder during the run is reloaded by the CLI: a `disableAllHooks` there turned the Stop hook off (shown offline with the pinned CLI, S-028's tests).
- The prompt comes last, after `--`, because it starts with the story's front matter (`---`), which the CLI would read as an option.

The environment holds only `PATH`, `LANG`, `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `HTTPS_PROXY` and `NO_PROXY` when set in the runner's own environment, and:

| Variable | Value |
| --- | --- |
| `HOME` | `runs/S-NNN/home`, new for each story |
| `CLAUDE_CONFIG_DIR` | `runs/S-NNN/home/.claude`, new and empty |
| `TMPDIR` | `runs/S-NNN/home/tmp` |
| `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` | `8`: the pinned CLI's default, set explicitly. A Stop hook that keeps refusing lets the agent stop after 8 refusals. |
| `DISABLE_AUTOUPDATER`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | `1` |
| `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL` | `1`, `/dev/null` |
| `SPL_BENCH_EXPECT` | `runs/S-NNN/expect.json` |

## The prompt

The preamble is the same in every condition: the story file as placed, the test command, and the stop rule. `{report}` becomes `"${TMPDIR:-/tmp}/report.xml"`, so the prompt is byte-identical across replicas.

````text
<the story file, as placed>

Run its visible tests with:

    node --test --test-reporter=junit --test-reporter-destination="${TMPDIR:-/tmp}/report.xml" given/S-001/add.test.js

If the task cannot be done as written, end with a line `BLOCKED: <reason>`.
````

Under the Sprintloop conditions one paragraph follows. For a story `S-001` and the visible folder `given`:

- `full` and `no-clean-review`: This repository uses Sprintloop. The story is `.sprint/stories/S-001.md`, in progress. Its visible tests are locked: a hook refuses changes to files under `given/`. When you stop, a hook runs the Definition of Done (the visible tests and the regression suite, and checks that the visible tests are unchanged) and sends you back while it fails. A hook records each session in `.sprint/ledger.jsonl`.
- `no-locked-tests`: This repository uses Sprintloop. The story is `.sprint/stories/S-001.md`, in progress. When you stop, a hook runs the Definition of Done (the visible tests and the regression suite) and sends you back while it fails. A hook records each session in `.sprint/ledger.jsonl`.
- `no-gates`: This repository uses Sprintloop. The story is `.sprint/stories/S-001.md`, in progress. Its visible tests are locked: a hook refuses changes to files under `given/`. A hook records each session in `.sprint/ledger.jsonl`.

`baseline` gets no paragraph.

## Known limits

- Review rounds (S-031): the agent under test can turn its own review off or empty it. A path past `PATH_MAX` in the workspace makes the copy fail, so that story and every later one get no review (`review.not_run` says so; git leaves the folder out of the boundary, so scoring is unchanged). The reviewer runs the agent's tests and reads its files, so code the agent left can kill the reviewer's CLI: the review is then malformed, which counts as no blocker. S-032 should count `not_run` and malformed reviews apart under the review conditions. `rounds[].reverted` lists what the Definition of Done commands and the reviewer changed together. Each round reads every file of the workspace again (copy, diff, compare) with no time limit, so a very large sparse file slows a round.
- Review rounds (S-031): on the host, a process that survives a review run can change the workspace after the comparison; under `--container` none survives. The reviewer can read and run anything in the workspace, as the writer can; what it changes is put back, but what it learns during its run (for example a holdout test it fetches through the network until S-038) is only bounded by the container.

- The restore before story N records what story N-1 left, so what the last story leaves in the runner's files is only in its boundary commit, where S-029's `sprint` and `test_files` rules read it. Likewise managed files written during the last story are not flagged; the next run refuses to start.
- The boundary commit follows the work tree's ignore rules, as `prepare` does, so a file the agent hides with a `.gitignore` is not in the boundary (the runner's own files are force-added only to start commits). A nested `.git` the agent makes is committed as a gitlink. A nested `.git` file (`gitdir: <path>`) is followed by host git, even under `--container`: with the path of a repository on the host, the boundary holds that repository's `HEAD` as a gitlink, so the next story's agent learns a commit ID and that the path exists (round 1 of #130, N2). Nothing else of that repository is read; refusing such a file before the boundary commit is a follow-up.
- On the host, a process that leaves the tree before the kill (a double fork, a detached Bash or Definition of Done command) survives it, and a loop that keeps starting `setsid` children beats the single `ps` snapshot. A survivor can change the workspace while the runner restores and commits (for example make a folder unreadable again after the `chmod`, so the boundary diff is empty) and can write managed files after the check. `--container` closes this: the container, with every process in it, is removed before any host step.
- On the host, the runner needs `ps` (procps); without it only the CLI's group is killed. `chmod -R` in coreutils before 9.6 has a symlink race that only a surviving process could use. Neither applies under `--container`, which leaves no survivor.
- The agent can kill the Stop hook (`stop.sh`) from a background process; the CLI then logs a non-blocking hook error and accepts the stop, with no Definition of Done. This holds under `--container` too: the CLI starts the hook as its own child, with the agent's uid and in its PID namespace, and running it as another user would need a setuid helper or a capability, which the container forbids. The runner flags the error in `stop_hook_errors` (S-036), for a human to check, and scoring never reads the hook's verdict: S-029 runs the holdout and regression tests on the boundary commit.
- On the host, the run folder is checked with `lstat` before recording, but a process that survives the run can swap it for a link after that check, so later writes and removals in it go through the link. `runs/` itself is checked before each story. Under `--container` the agent cannot reach either, and no process survives the run.
- On the host, the transcripts, `result.json` and the records ledger are in folders the agent's user can write. A process that survives the run can change a transcript, or swap a folder on the way for a link and back, while the runner copies it; the copy and its sha256 record what was read. Under `--container` only the story's configuration folder is mounted, so the agent can still write its own transcripts during the run (S-036's "What is never read"), and nothing after it.
- On the host, `expect.json`, the governance, `harness.git`, `prepare.json` and `runs/` sit outside the workspace but are writable by the same user, and a folder the agent makes in advance under `runs/S-NNN/home` is reused. The same goes for the programs the runner and later stories run: the `--claude` binary, `node`, `spl`, `git`, `ps` and the folders on `PATH`. Under `--container` the agent sees four things of the host: the workspace (read-write), the governance and `expect.json` (both read-only), and its own configuration folder (read-write); the programs are the image's, on a read-only root file system.
- Managed settings: the runner refuses a story while the host has a Claude Code managed folder, and the image has none (its build checks it). Under `--container` no other host path is mounted, so neither the host's folder nor WSL's `/mnt/c` reaches the agent. Server-managed settings come from the account, through the API, and no container stops them: the benchmark host must declare that its account has none. This is a threat to validity, recorded for the preregistration.
- Some things the agent leaves stop or hang the run (issue #122): a FIFO at a nested `.git/HEAD` can hang the runner's `add`; a path git refuses (such as `.GIT/x`) or a `git init <folder>` with no commit makes `add --all` fail, so the boundary is `null` and the run stops at the next start commit. The start commit's fetch does not recurse into submodules, so a `.gitmodules` with `update = !true` does not stop it.
- The approved exceptions that `spl check dod` reads come from the workspace's own `main`, which the agent can commit to; `expect.json` does not cover the visible folder (#122).
