# Preparing a replica: `spl bench prepare`

`spl bench prepare` (S-027) sets up one replica of one condition. The runner (S-028) then runs the writer story after story in it, and the scorer (S-029) reads it. The record it writes, `prepare.json`, is described in [format.md](format.md).

```sh
spl bench prepare <benchmark> --condition <name> --replica <n> --out <dir> [--repo <path>] [--claude <path> | --container <image>] [--review-rounds <n>]
```

- `<benchmark>` must pass `spl bench validate`. `--repo` gives a local clone or bundle of its repository, as for `validate`.
- `--condition` is one of `baseline`, `full`, `no-locked-tests`, `no-gates` and `no-clean-review` (E7's table).
- `--review-rounds` (S-031) is the most clean-context review rounds of each story, from 0 to 100 (default 0), recorded in `prepare.json` for `spl bench run` ([run.md](run.md#review-rounds)). Above 0 it is refused under `baseline` and `no-clean-review`, which have none.
- `--replica` is a whole number from 1.
- `--out` must not exist (its parent must), or be an empty folder. It must not be inside the benchmark folder or the repository's local source, or below a folder that holds a `prepare.json` or a `.sprint/` (another replica, or a Sprintloop project whose hooks would find it).
- `--claude` is the Claude Code binary whose version is recorded (default: `claude` on `PATH`). `prepare` runs only `<claude> --version`, and refuses to go on if the first line does not start with a version.
- `--container` (S-030) prepares the replica for `spl bench run --container`: the setup runs in the agent's image, the versions are the image's `claude --version` and `spl --version`, the hooks call the image's node and spl, and `prepare.json` records the image's ID. It refuses `--claude`, an image that docker cannot inspect, and a runner running as root ([container.md](container.md)).

On any failure it exits 1 with a message and removes everything it made, whatever the names and modes the setup left: a new `--out` is removed, an existing empty one is left empty. If `--out` cannot be emptied, or is no longer the folder that `prepare` made or found, the message says so and nothing outside it is removed. The message is one line (when the benchmark does not validate, its first five problems follow below, one line each), with the control characters of any name in it escaped. `<dir>`, a new one or an existing empty `--out`, ends at mode 0700, so other local users cannot reach the replica. `prepare` drops the relative and empty entries of its own `PATH` when it starts, so the setup (on the host too) and every program `prepare` runs are found only in absolute folders.

## What it builds

```text
<dir>/workspace/            the agent's work tree: the pinned tree after the setup
<dir>/workspace/.git/       one root commit, one branch; no tag, remote, reflog, alternates or hooks
<dir>/workspace/.sprint/    the Sprintloop conditions only: the epic and workflow.yaml, no story
<dir>/harness.git/          the harness's git directory, on the same root commit, with the workspace as its work tree
<dir>/deps/                 a copy of the files git ignores after the setup (node_modules, for example)
<dir>/governance/           out of the agent's reach; files and folders read-only
<dir>/prepare.json
```

1. The pinned commit's tree is checked out of a bare clone made with no template in a temporary folder, which is removed before the setup runs, so no object of the benchmark's history reaches the replica. Gitlinks (submodules) in the pinned tree are dropped: the workspace gets neither the submodule nor its folder's content.
2. The setup command runs once with `sh -c` in the workspace, before any git directory exists there, with only `PATH`, `HOME`, `LANG`, `LC_ALL`, the proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, upper or lower case, when set), `CI=1` and a new empty `TMPDIR` in its environment. A proxy URL that holds credentials reaches the setup. The bare clone is removed before it runs, so it cannot read the benchmark's history. Afterwards, in any condition, `<dir>` must hold only the workspace, and the workspace must hold no `.git` at any depth (inside an ignored dependency too, such as `node_modules/x/.git`), no `.sprint` at its root (a folder, a file or a symlink: they are the harness's), and no symlink whose target is absolute, is not in normal form (the target equals Node's `path.normalize` of it: `..` only at its start, and no empty part and no `.` part except a bare `.`, so `./x`, `a/./b`, `a//b` and `a/../b` are refused while `.`, `./`, `x/` and `../x` are kept; no `link/..` is then judged as text: #118), or resolves outside the workspace. A name anywhere in the workspace that is not UTF-8 is refused too: read as text, it would name another file. The setup must leave no process running: on a host these checks are a point in time, and a process left behind could change the workspace afterwards. The setup can also read `prepare`'s own environment through `/proc/$PPID/environ`, so the minimal environment keeps secrets from honest install scripts only. It runs third-party install scripts: on a host this is for development with trusted benchmarks only, and the pilot runs it in S-030's image. With `--container` it runs there, as the runner's uid, with only the workspace mounted (at the same path), `HOME` and `TMPDIR` at the container's private `/tmp`, `CI=1`, a network of its own that is open for the install, joined by no other container and removed afterwards (S-038), and the proxy variables and `LANG`/`LC_ALL` passed by name. No API key and no base URL reach it by any route. The two version runs get `--network=none`. The root file system is read-only and `/tmp` is a `noexec` tmpfs, so a setup that writes outside the workspace (`corepack enable`, a global `npm install`) or runs a program from `/tmp` fails, and `prepare` with it; the container is removed afterwards, so it leaves no process behind, and the checks below run on the host and read the workspace only as data.
3. `harness.git` commits every file of the pinned tree that is still there, even one that the tree's own ignore rules match, and every other file those rules do not match, as a root commit with a fixed author, committer, date and message ("Pinned tree after the setup": the benchmark's id and commit are only in `prepare.json`). So the same benchmark and setup output give the same start commit in every condition and replica. The list of the pinned files goes to git in a file, `pinned-paths`, in `prepare`'s temporary folder. It is made new, never written through a link that is there already. A host setup can still redirect the `pinned-paths` list by replacing the scratch folder that holds it, the parent of its own `TMPDIR`: the list is then written where that folder leads. This gives the setup nothing new, since on a host it runs as the same user and could write there itself; with `--container` that folder is not mounted.
4. The ignored files (not in the pinned tree, matched by its ignore rules) stay in the workspace, and a copy (never a hard link) goes to `deps`. A symlink among them, such as npm's `node_modules/.bin/*`, is copied as a symlink with the same target text (S-051). After the copy, `prepare` refuses (exit 1, nothing kept) a link in `deps` whose target is absolute, is not in normal form, climbs with its leading `..` above `deps`, or does not resolve, by the kernel and through any other link, to a path inside one of `deps`' top-level entries: a link outside `deps`, to `deps` itself, through a link outside it, dangling, or too long to resolve. A link is resolved through its own path, so its own hop counts, and one that needs more links than the kernel follows in one lookup (40 on Linux: `ELOOP`, a loop among them) is refused. That limit of 40 also counts the links on the replica's own path, so a long chain in `deps` that is kept at one path can be refused at another that goes through a link. A replica whose own path is about 4 KiB long (the kernel's limit for a path) makes the links in `deps` fail closed: they do not resolve, so they are refused. A name that is not UTF-8 is refused before this check (step 2), so it never reaches `deps`; `score` refuses such a name in `deps` too. `prepare.json` records a link as the sha256 of its target text, the same record as a file whose bytes are that text, so `prepare` also refuses a regular file in `deps` whose bytes (under 4 KiB) would pass as such a link at its path, or would need too many links to tell (`ELOOP`): then the scorer tells a link from a file by its text alone ([format.md](format.md#scoring-a-replica)).
5. The governance is written, and under the Sprintloop conditions its `sprint/` folder is copied to `workspace/.sprint/`. `.sprint/` is not in the root commit: S-028 commits it with the first story's start commit.
6. The workspace's `.git` is a new repository that fetches only the root commit from `harness.git`.
7. `prepare` refuses the replica if any file in the workspace, `deps` or the governance, or any object in either git directory, has the bytes of a holdout file or of a reference solution (S-033).
8. `prepare.json` records the sha256 of every file in the workspace (except `.git`), `deps` and the governance. A symlink is recorded as the sha256 of its target text; links are never followed.

Every git command ignores the system and global configuration, the host's global ignore and attributes files (`core.excludesFile` and `core.attributesFile` are `/dev/null`, since git reads `~/.config/git/ignore` even without a global config) and the system attributes file (`GIT_ATTR_NOSYSTEM=1`, for `/etc/gitattributes`), and runs with hooks off and only local transports. So the start commit does not depend on the host.

## The governance

Every file there is mode 0444 (the launcher 0555) and every folder 0555. That stops an accident, not the agent's owner: the real boundary is S-030's read-only mount (`spl bench run --container`, [container.md](container.md)), whose argument S-030's tests check.

| File | Conditions | What it is |
| --- | --- | --- |
| `writer/settings.json` | all | The hooks of the condition's row in E7's table, and nothing else. `baseline` has none. |
| `writer/stop.sh` | `full`, `no-locked-tests`, `no-clean-review` | The Stop launcher. |
| `sprint/workflow.yaml`, `sprint/epics/<epic>.md` | all but `baseline` | The `.sprint/` files the workspace starts with, which S-028 restores before each story. |
| `review/reviewer.md` | `full`, `no-locked-tests`, `no-gates` | The plugin's reviewer agent, for S-031's review runs only. |

Each hook keeps the contract of the plugin's `hooks.json` (S-014): the same matcher, timeouts and `onFailure`. Each calls `spl` by absolute path, as `<node> <spl's dist/cli.js> hook <event>`, so the paths of the host that prepared the replica are written into the settings: prepare a replica where it will run. With `--container` they are the image's, `/usr/local/bin/node` and `/usr/local/lib/node_modules/sprintloop/dist/cli.js`, which the image's build checks.

| Hook | `baseline` | `full` | `no-locked-tests` | `no-gates` | `no-clean-review` |
| --- | --- | --- | --- | --- | --- |
| PreToolUse (oracle, S-008) | no | yes | no | yes | yes |
| Stop (Definition of Done) | no | yes | yes, `--no-oracle` | no | yes |
| SessionEnd (ledger) | no | yes | yes | yes | yes |

The workspace's `workflow.yaml` is Sprintloop's default workflow with `oracle.protected_paths` set to `<visible folder>/**` and no `dod_local` commands: S-028 sets them for each story.

### The Stop launcher

Claude Code ignores `onFailure` on Stop, so a Stop hook that crashes lets the agent stop with no Definition of Done. The plugin's own launcher cannot pass `--no-oracle`. So the settings run `/bin/sh -c '[ -r "$0" ] || exit 2; . "$0"; exit 2' <dir>/governance/writer/stop.sh`, so that a missing or unreadable launcher blocks too (bash would exit 127, which does not block). The launcher runs `spl hook stop` (with `--no-oracle` under `no-locked-tests`) with the hook input on stdin, and:
- passes spl's exit 2 through, with spl's output on stderr;
- passes spl's exit 0 through only when spl printed its report on stdout. spl prints it only after a Definition of Done ran; with no story in progress (the agent's script set it to `done`, or removed `.sprint/`) it exits 0 silently, and the launcher blocks;
- turns any other exit (a crash, a signal, an spl that does not know `--no-oracle`) into 2, which blocks the stop;
- under `no-locked-tests`, also blocks an exit 0 unless spl printed "oracle check skipped (--no-oracle)". The harness always has one story in progress, so a passing Definition of Done always prints it.

With `--no-oracle` the Definition of Done runs no git command, so the harness's own checks (S-028's restore, S-029's tamper rules) must cover the repository.

## What the runner (S-028) must pass

- `--settings <dir>/governance/writer/settings.json`, so the hooks come from the governance, not the plugin. S-028's tests must show, with the pinned CLI offline, that these hooks fire.
- `--setting-sources ""`, never `project` or `local`: the workspace's own `.claude/settings.json` and `.claude/settings.local.json` must not be read, since S-008 does not guard `.claude/` and a workspace settings file would get round the governance. S-028 found that `user` is not safe either: the CLI reloads a user `settings.json` that the agent writes into its configuration folder during the run, so the runner reads no settings file at all ([run.md](run.md)).
- No `--agents` and no plugin for writer runs. Only review runs (S-031) get `<dir>/governance/review/reviewer.md`.
