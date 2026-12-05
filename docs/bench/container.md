# The agent's container

**Who may run it.** `--container` needs rootful Docker on Linux. Membership of the `docker` group is root on the host (it can start a privileged container), so only a trusted account, on a machine kept for the benchmark, runs `prepare --container` and `run --container`. On such an account a host-mode `run`, or a host-mode `prepare` with a setup, also runs the agent's or the benchmark's code with that power: host runs are for development with stubs only.

S-030 runs every agent run of a replica in a container of one pinned image, so that the agent sees only its workspace, the governance (read-only) and its own configuration folder, and nothing of the story outlives its run. [`spl bench prepare --container`](prepare.md) runs the benchmark's setup there too. The host steps around each story ([run.md](run.md): restore, start and boundary commits, recording) stay on the host and read what the agent left only as data.

## The image

`bench/container/Dockerfile`:

- the base image is `node:22.23.5-bookworm`, pinned by the digest of the image index that Docker Hub served on 2026-12-04 (`sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e`). Bookworm brings git, which `spl` and the agent use;
- Claude Code is installed at the exact version this repository pins in `package.json` (2.1.331). Changing it changes the instrument, so it is a recorded decision;
- Sprintloop is installed from the `npm pack` tarball of the checkout, the only file copied in. Its own dependencies come from the npm registry when the image is built (the tarball holds no lockfile), so two builds can differ: the image ID in `prepare.json` is what pins a replica;
- the build checks that node and spl are where the hooks call them (`/usr/local/bin/node`, `/usr/local/lib/node_modules/sprintloop/dist/cli.js`) and that there is no `/etc/claude-code`, the managed folder that the CLI would read in every story;
- `tini` (Debian bookworm's package, pinned at `0.19.0-1`, the version in the dpkg status of bookworm images that install it) is PID 1, so the processes the agent orphans are reaped and do not count against the PID limit;
- its default user is `node`, not root.

Build the image before `prepare`, from the repository's root, after `npm run build` (`build.sh` refuses a `dist/` older than `src/`). A whole replica:

```sh
npm ci && npm run build
bench/container/build.sh sprintloop-bench:dev
spl bench prepare <benchmark> --condition full --replica 1 --out <dir> --container sprintloop-bench:dev
SPL_BENCH_MODEL=<model> spl bench run <dir> --benchmark <benchmark> --container sprintloop-bench:dev
spl bench score <dir> --benchmark <benchmark>
```

`build.sh` copies `bench/container/` and the tarball (as `sprintloop.tgz`) to a temporary folder and gives docker that folder as the whole build context.

## The image's ID

`prepare --container <image>` records the image's ID (`docker image inspect --format '{{.Id}}'`) in `prepare.json`'s `image_digest`. With Docker's classic image store the ID is the sha256 of the image's configuration, which names every layer by the digest of its content; with the containerd image store it is the digest of the image's manifest or index. Either way it is a content address, so two images with the same ID have the same files. A locally built image has no repository digest until it is pushed, and a repository digest changes with the registry's compression, so the ID is what both commands compare.

`run --container <image>` refuses to start, before it makes anything, when the image's ID is not `prepare.json`'s, when docker cannot inspect it, when the replica was prepared without `--container` (or a replica prepared with it is run without it), with `--claude`, and when the runner runs as root. It then starts every container by the ID, so a tag moved during the run changes nothing.

## What a story's container gets

```text
docker run --name spl-bench-<random>-S-NNN --user <uid>:<gid>
  --cap-drop=ALL --security-opt no-new-privileges --read-only --tmpfs /tmp --pids-limit 1024 --pull=never
  --mount type=bind,source=<dir>/workspace,target=<dir>/workspace
  --mount type=bind,source=<dir>/governance,target=<dir>/governance,readonly
  --mount type=bind,source=<dir>/runs/S-NNN/home,target=<dir>/runs/S-NNN/home
  --mount type=bind,source=<dir>/runs/S-NNN/expect.json,target=<dir>/runs/S-NNN/expect.json,readonly
  --workdir <dir>/workspace
  -e HOME=... -e CLAUDE_CONFIG_DIR=... (the values of run.md's table)
  -e ANTHROPIC_API_KEY -e ANTHROPIC_BASE_URL -e HTTPS_PROXY -e NO_PROXY -e LANG (those set)
  <image ID> claude <run.md's arguments>
```

- **Mounts.** Each at the same path inside, so the governance's settings, `HOME` and `SPL_BENCH_EXPECT` name the same files in and out. Nothing else of the host is mounted: not `runs/`, the records, `harness.git`, `prepare.json`, `deps`, the Docker socket or any other host folder (WSL's `/mnt/c` neither). `--mount` is used, never `-v`, which would make a missing host path as a root-owned folder. The runner `lstat`s every source first and refuses a link, which Docker would follow, and refuses a path that holds a comma, a quote or a line break, which the `--mount` syntax would misread, rather than quote it. The workspace and the governance are checked before the first story.
- **Variables.** The values the harness sets are passed as `-e NAME=value`. The runner's own variables (the API key, the base URL, the proxy, `LANG`) are passed by name only, `-e NAME`: docker reads the value from its own environment, so no argument holds it and `ps` does not show it. `PATH` is the image's. The docker client also adds the `proxies` of the runner's `~/.docker/config.json` to every container's environment, credentials included: leave them out of that file on a benchmark host.
- **User.** The runner's own uid and gid, so the host steps restore, commit and record what the agent left without root. Root's uid or gid is refused: with a rootful Docker the container's root is the host's root. The group may be `docker` (it is the primary group of GitHub's runner user, and of an account after `newgrp docker`), so every file the agent writes then belongs to that group: after each run the runner removes every setuid and setgid bit in the workspace and in the story's configuration folder (`chmod -R u+rwX,ug-s`), and `prepare` does the same after the setup; `prepare` also makes `<dir>` mode 0700, so other local users cannot reach the replica, so no file the agent leaves can run with the docker group's rights on the host. Rootless Docker maps uids to other host uids, so the runner could not restore the agent's files: it is not supported.
- **The client.** The runner finds `docker` once, in the absolute entries of its `PATH` only, and starts every docker call from `/`, never from the workspace: a relative or empty `PATH` entry (`node_modules/.bin`, `.`, a leading `:`) would otherwise run a `docker` that the agent or a dependency left in the workspace, on the host (round 1 of #130, B1). For the same reason `run` and `prepare` drop the relative and empty entries of their own `PATH` when they start, so host `git`, `chmod` and `ps` are found only in absolute folders too (round 2, R2-3).
- **Hardening.** No capabilities, no privilege gain (a setuid program cannot raise the agent's rights), a read-only root file system (the agent cannot change the image's programs, write `/etc/claude-code` or make the hooks' node and spl), a private `/tmp`, at most 1024 processes (a fork bomb stops there), and the image only by its ID (`--pull=never`). No `--privileged`, no `--cap-add`, no host namespace.
- **Network.** Open, for development only, until S-038's proxy holds the key and allows only the model API. Until then the agent reaches whatever the host's bridge reaches: the host's own services through the bridge gateway (an exposed Docker API there is root), the local network, a cloud provider's metadata endpoint, and the benchmark's upstream repository, where the holdout tests may be public.

## Its lifetime

Each story gets a container with a name of its own. When `claude` exits, the runner removes the container (`docker rm --force`) before the `chmod`, the boundary commit and the recording, so no process of the story is left to change what those steps read. At the time limit it kills the container first (`docker kill`), then the docker client, then removes the container. If the container cannot be removed, the run stops: nothing may outlive a story. When the runner gets SIGINT, SIGTERM or SIGHUP, it kills the docker client's process group (so a container the client has not made yet is never made), kills and removes the container that runs, and exits with 128 and the signal's number. The story's docker client runs in a process group of its own, and every other docker call (`image inspect`, the version runs, `kill`, `rm`) in a session of its own (`setsid`, where it exists), so a Ctrl-C at the terminal reaches only the runner and never stops a removal halfway; the handlers stay installed and ignore a repeat. A signal that arrives between stories, during the host steps, is handled when the runner next yields: before the next story's client starts, or, if it is handled only after that client started, the handler kills that client's group and removes its container. Either way no later story runs, and the run exits 128 + n, after the last story's host steps too. `prepare --container` does the same during the setup, and removes everything it made, as on any other failure.

## What the container does not change

- The Stop hook stays in the agent's reach: the CLI starts it as its own child, with the agent's uid and in its PID namespace, so a background process of the agent can kill it, and the CLI then accepts the stop with no Definition of Done (S-036). Running it as another user needs a setuid helper or a capability, which the hardening above forbids. `stop_hook_errors` is the evidence, for a human to check, and scoring reads the boundary commit, never the hook's verdict.
- The agent writes its own transcripts during the run: recording copies what is there after the run (run.md).
- Server-managed settings come from the account through the API: no container stops them. The benchmark host must declare that its account has none (run.md's Known limits).
- The host steps are S-028's and S-036's: host git runs only in `harness.git` with the system and global configuration ignored, never in the workspace's `.git`, and follows no link of the workspace. S-030's tests plant a hook, `core.fsmonitor`, filters, a signer, an `include.path`, a gate command and a link to a host file in the workspace, and check that none of them runs or is read on the host.
