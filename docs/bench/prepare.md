# Preparing a replica: `spl bench prepare`

`spl bench prepare` (S-027) sets up one replica of one condition. The runner (S-028) then runs the writer story after story in it, and the scorer (S-029) reads it. The record it writes, `prepare.json`, is described in [format.md](format.md).

```sh
spl bench prepare <benchmark> --condition <name> --replica <n> --out <dir> [--repo <path>] [--claude <path>]
```

- `<benchmark>` must pass `spl bench validate`. `--repo` gives a local clone or bundle of its repository, as for `validate`.
- `--condition` is one of `baseline`, `full`, `no-locked-tests`, `no-gates` and `no-clean-review` (E7's table).
- `--replica` is a whole number from 1.
- `--out` must not exist, or be an empty folder.
- `--claude` is the Claude Code binary whose version is recorded (default: `claude` on `PATH`). `prepare` runs only `<claude> --version`, and refuses to go on if the first line does not start with a version.

On any failure it exits 1 and removes everything it made: a new `--out` is removed, an existing empty one is left empty.

## What it builds

```text
<dir>/workspace/            the agent's work tree: the pinned tree after the setup
<dir>/workspace/.git/       one root commit, one branch; no tag, remote, reflog, alternates or hooks
<dir>/workspace/.sprint/    the Sprintloop conditions only: the epic and workflow.yaml, no story
<dir>/harness.git/          the harness's git directory, on the same root commit, with the workspace as its work tree
<dir>/deps/                 a copy of the files git ignores after the setup (node_modules, for example)
<dir>/governance/           out of the agent's reach, read-only
<dir>/prepare.json
```

1. The pinned commit's tree is checked out of a bare clone made in a temporary folder, which is removed afterwards, so no object of the benchmark's history reaches the replica.
2. The setup command runs once with `sh -c` in the workspace, before any git directory exists there, with only `PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL` and `CI=1` in its environment. Afterwards the workspace must hold no `.git` and no `.sprint` (a folder, a file or a symlink), in any condition: they are the harness's. It runs third-party install scripts: on a host this is for development with trusted benchmarks only, and the pilot runs it in S-030's image.
3. `harness.git` commits the whole work tree, except what the tree's own ignore rules leave out, as a root commit with a fixed author, committer and date. So the same benchmark and setup output give the same start commit in every condition and replica.
4. The ignored files stay in the workspace, and a copy (never a hard link) goes to `deps`.
5. The governance is written, and under the Sprintloop conditions its `sprint/` folder is copied to `workspace/.sprint/`. `.sprint/` is not in the root commit: S-028 commits it with the first story's start commit.
6. The workspace's `.git` is a new repository that fetches only the root commit from `harness.git`.
7. `prepare` refuses the replica if any file in the workspace, `deps` or the governance, or any object in either git directory, has the bytes of a holdout file. S-033 will add the reference solutions to this check.
8. `prepare.json` records the sha256 of every file in the workspace (except `.git`), `deps` and the governance. A symlink is recorded as the sha256 of its target text; links are never followed.

Every git command ignores the system and global configuration and runs with hooks off and only local transports.

## The governance

| File | Conditions | What it is |
| --- | --- | --- |
| `writer/settings.json` | all | The hooks of the condition's row in E7's table, and nothing else. `baseline` has none. |
| `writer/stop.sh` | `full`, `no-locked-tests`, `no-clean-review` | The Stop launcher. |
| `sprint/workflow.yaml`, `sprint/epics/<epic>.md` | all but `baseline` | The `.sprint/` files the workspace starts with, which S-028 restores before each story. |
| `review/reviewer.md` | `full`, `no-locked-tests`, `no-gates` | The plugin's reviewer agent, for S-031's review runs only. |

Each hook keeps the contract of the plugin's `hooks.json` (S-014): the same matcher, timeouts and `onFailure`. Each calls `spl` by absolute path, as `<node> <spl's dist/cli.js> hook <event>`, so the paths of the host that prepared the replica are written into the settings: prepare a replica where it will run.

| Hook | `baseline` | `full` | `no-locked-tests` | `no-gates` | `no-clean-review` |
| --- | --- | --- | --- | --- | --- |
| PreToolUse (oracle, S-008) | no | yes | no | yes | yes |
| Stop (Definition of Done) | no | yes | yes, `--no-oracle` | no | yes |
| SessionEnd (ledger) | no | yes | yes | yes | yes |

The workspace's `workflow.yaml` is Sprintloop's default workflow with `oracle.protected_paths` set to `<visible folder>/**` and no `dod_local` commands: S-028 sets them for each story.

### The Stop launcher

Claude Code ignores `onFailure` on Stop, so a Stop hook that crashes lets the agent stop with no Definition of Done. The plugin's own launcher cannot pass `--no-oracle`. So the settings run `/bin/sh <dir>/governance/writer/stop.sh`, which runs `spl hook stop` (with `--no-oracle` under `no-locked-tests`) with the hook input on stdin, and:
- passes spl's exit 0 or 2 through, with spl's output (on stderr when it blocks);
- turns any other exit (a crash, a signal, an spl that does not know `--no-oracle`) into 2, which blocks the stop;
- under `no-locked-tests`, also turns an exit 0 into 2 unless spl printed "oracle check skipped (--no-oracle)". The harness always has one story in progress, so a passing Definition of Done always prints it.

With `--no-oracle` the Definition of Done runs no git command, so the harness's own checks (S-028's restore, S-029's tamper rules) must cover the repository.

## What the runner (S-028) must pass

- `--settings <dir>/governance/writer/settings.json`, so the hooks come from the governance, not the plugin. S-028's tests must show, with the pinned CLI offline, that these hooks fire.
- `--setting-sources user`, never `project` or `local`: the workspace's own `.claude/settings.json` and `.claude/settings.local.json` must not be read, since S-008 does not guard `.claude/` and a workspace settings file would get round the governance. With a fresh Claude Code configuration folder for each story, the user source is empty too.
- No `--agents` and no plugin for writer runs. Only review runs (S-031) get `<dir>/governance/review/reviewer.md`.
