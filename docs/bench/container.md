# The agent's container

**Who may run it.** `--container` needs rootful Docker on Linux. Membership of the `docker` group is root on the host (it can start a privileged container), so only a trusted account, on a machine kept for the benchmark, runs `prepare --container` and `run --container`. On such an account a host-mode `run`, or a host-mode `prepare` with a setup, also runs the agent's or the benchmark's code with that power: host runs are for development with stubs only.

S-030 runs every agent run of a replica in a container of one pinned image, so that the agent sees only its workspace, the governance (read-only) and its own configuration folder, and nothing of the story outlives its run. [`spl bench prepare --container`](prepare.md) runs the benchmark's setup there too. The host steps around each story ([run.md](run.md): restore, start and boundary commits, recording) stay on the host and read what the agent left only as data.

## The image

`bench/container/Dockerfile`:

- the base image is `node:22.23.5-trixie`, pinned by the digest of the image index that Docker Hub served on 2026-12-13 (`sha256:7c1d7ed634ec5ae8e3f90c04dce4711ea396b275cbb47f6ed235354dc0d84062`). Trixie brings git 2.47 (`1:2.47.3-0+deb13u1`), which `spl` and the agent use;
- the build's first step runs `check-git.sh`, bind-mounted for that step only, and fails unless the image's `git version` reads 2.41 or later (see [The git floor](#the-git-floor));
- Claude Code is installed at the exact version this repository pins in `package.json` (2.1.331). Changing it changes the instrument, so it is a recorded decision;
- Sprintloop is installed from the `npm pack` tarball of the checkout, the only file copied in. Its own dependencies come from the npm registry when the image is built (the tarball holds no lockfile), so two builds can differ: the image ID in `prepare.json` is what pins a replica;
- the build checks that node and spl are where the hooks call them (`/usr/local/bin/node`, `/usr/local/lib/node_modules/sprintloop/dist/cli.js`) and that there is no `/etc/claude-code`, the managed folder that the CLI would read in every story;
- `tini` (Debian trixie's package, pinned at `0.19.0-3+b8`, the version in the dpkg status of trixie images that install it, on amd64 and arm64) is PID 1, so the processes the agent orphans are reaped and do not count against the PID limit;
- the tini pin will expire: trixie rebuilds `tini` against each glibc update (`+b8` is its eighth build) and its archive keeps only the latest build, so once `+b8` is replaced the build stops at `apt-get install ... tini=0.19.0-3+b8` with `E: Version '0.19.0-3+b8' for 'tini' was not found`. The fix is to read tini's version again from the new data, as the Dockerfile's comment says, and pin it, recorded as a change of the instrument;
- its default user is `node`, not root.

### The git floor

The image's git must be 2.41 or later. While a story is in progress the oracle hook ([S-047](../../.sprint/stories/S-047.md), [limitations](../limitations.md)) runs `git --attr-source=<commit> status` and fails closed on an older git, blocking every tool call; under `full` every story of a run is in progress, so the first tool call of the first story would be refused and the condition would measure nothing. `spl bench run` and `check-reference` pass `--attr-source` to git too (git 2.40 lacks it as a global option and stops with `unknown option --attr-source`). `check-git.sh` reads `git version` like `gitSupportsAttrSource` in `src/gates/pr/check.ts` (the major and minor after `git version`) but more strictly: it takes one line only, anchored at its start, and its floor is 2.41, where that function accepts 2.40 (the PR check's floor): an older version, a `git version` that fails, and output that does not read as `git version X.Y` stop the build with a message naming what it found and 2.41. It needs BuildKit for `RUN --mount`, Docker's default builder since 23.0; the legacy builder stops at that step.

**A change of the instrument.** Until S-059 (2026-12-13) the base was `node:22.23.5-bookworm` (index `sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e`, served on 2026-12-04), with git 2.39.5 and tini `0.19.0-1`. S-059 moved it to trixie for its git: Node and Claude Code are at the same versions, and the Debian release under them changed. No replica was prepared or run with the bookworm image, so no recorded data comes from it. The trixie digest and versions were read through Docker Hub's registry (`registry-1.docker.io`): git in the `var/lib/dpkg/status` of the image's own amd64 layers, and tini in that of `jenkins/jenkins:latest` (index `sha256:f41f11f190273a28aacbc2e3bef79e7df2804df0d8f93616c75fcce8d21952f0` on 2026-12-13, built on the same trixie base layer, `base-files 13.8+deb13u8`), amd64 and arm64.

Build the image before `prepare`, from the repository's root, after `npm run build` (`build.sh` refuses a `dist/` older than `src/`). A whole replica:

```sh
npm ci && npm run build
bench/container/build.sh sprintloop-bench:dev
spl bench prepare <benchmark> --condition full --replica 1 --out <dir> --container sprintloop-bench:dev
SPL_BENCH_MODEL=<model> spl bench run <dir> --benchmark <benchmark> --container sprintloop-bench:dev
# Then, in a step of its own, apart from the run that needs the API key:
spl bench score <dir> --benchmark <benchmark> --container sprintloop-bench:dev
```

`build.sh` copies `bench/container/` and the tarball (as `sprintloop.tgz`) to a temporary folder and gives docker that folder as the whole build context.

## The image's ID

`prepare --container <image>` records the image's ID (`docker image inspect --format '{{.Id}}'`) in `prepare.json`'s `image_digest`. With Docker's classic image store the ID is the sha256 of the image's configuration, which names every layer by the digest of its content; with the containerd image store it is the digest of the image's manifest or index. Either way it is a content address, so two images with the same ID have the same files. A locally built image has no repository digest until it is pushed, and a repository digest changes with the registry's compression, so the ID is what both commands compare.

`run --container <image>` refuses to start, before it makes anything, when the image's ID is not `prepare.json`'s, when docker cannot inspect it, when the replica was prepared without `--container` (or a replica prepared with it is run without it), with `--claude`, and when the runner runs as root. It then starts every container by the ID, so a tag moved during the run changes nothing.

## What a story's container gets

```text
docker run --name spl-bench-<random>-S-NNN --user <uid>:<gid>
  --cap-drop=ALL --security-opt no-new-privileges --read-only --tmpfs /tmp --pids-limit 1024 --pull=never
  --network=spl-bench-<random>-proxy-internal --dns=192.0.2.1
  --mount type=bind,source=<dir>/workspace,target=<dir>/workspace
  --mount type=bind,source=<dir>/governance,target=<dir>/governance,readonly
  --mount type=bind,source=<dir>/runs/S-NNN/home,target=<dir>/runs/S-NNN/home
  --mount type=bind,source=<dir>/runs/S-NNN/expect.json,target=<dir>/runs/S-NNN/expect.json,readonly
  --workdir <dir>/workspace
  -e HOME=... -e CLAUDE_CONFIG_DIR=... (the values of run.md's table)
  -e ANTHROPIC_API_KEY=sk-ant-dummy -e ANTHROPIC_BASE_URL=http://spl-model-api:8080
  -e LANG (when set)
  <image ID> claude <run.md's arguments>
```

- **Mounts.** Each at the same path inside, so the governance's settings, `HOME` and `SPL_BENCH_EXPECT` name the same files in and out. Nothing else of the host is mounted: not `runs/`, the records, `harness.git`, `prepare.json`, `deps`, the Docker socket or any other host folder (WSL's `/mnt/c` neither). `--mount` is used, never `-v`, which would make a missing host path as a root-owned folder. The runner `lstat`s every source first and refuses a link, which Docker would follow, and refuses a path that holds a comma, a quote or a line break, which the `--mount` syntax would misread, rather than quote it. The workspace and the governance are checked before the first story.
- **Variables.** The values the harness sets are passed as `-e NAME=value`, among them a fixed dummy key and the proxy's URL (S-038, [The model API proxy](#the-model-api-proxy)). Of the runner's own variables only `LANG` is passed, by name (`-e LANG`): the API key, the base URL and the proxy variables never reach the agent. `PATH` is the image's. The docker client also adds the `proxies` of the runner's `~/.docker/config.json` to every container's environment, credentials included: leave them out of that file on a benchmark host.
- **User.** The runner's own uid and gid, so the host steps restore, commit and record what the agent left without root. Root's uid or gid is refused: with a rootful Docker the container's root is the host's root. The group may be `docker` (it is the primary group of GitHub's runner user, and of an account after `newgrp docker`), so every file the agent writes then belongs to that group: after each run the runner removes every setuid and setgid bit in the workspace and in the story's configuration folder (`chmod -R u+rwX,ug-s`), and `prepare` does the same after the setup; `prepare` also makes `<dir>` mode 0700, so other local users cannot reach the replica, so no file the agent leaves can run with the docker group's rights on the host. Rootless Docker maps uids to other host uids, so the runner could not restore the agent's files: it is not supported.
- **The client.** The runner finds `docker` once, in the absolute entries of its `PATH` only, and starts every docker call from `/`, never from the workspace: a relative or empty `PATH` entry (`node_modules/.bin`, `.`, a leading `:`) would otherwise run a `docker` that the agent or a dependency left in the workspace, on the host (round 1 of #130, B1). For the same reason `run` and `prepare` drop the relative and empty entries of their own `PATH` when they start, so host `git`, `chmod` and `ps` are found only in absolute folders too (round 2, R2-3).
- **Hardening.** No capabilities, no privilege gain (a setuid program cannot raise the agent's rights), a read-only root file system (the agent cannot change the image's programs, write `/etc/claude-code` or make the hooks' node and spl), a private `/tmp`, at most 1024 processes (a fork bomb stops there), and the image only by its ID (`--pull=never`). No `--privileged`, no `--cap-add`, no host namespace.
- **Network.** The run's internal network only (S-038): the proxy is its one other member, and it has no route out, so the agent reaches neither the local network, a metadata endpoint nor the benchmark's upstream repository. The host itself is not shut out: its services that listen on every address may answer at the network's gateway ([Limits](#the-model-api-proxy), "The host"). No `--network host`, no `--add-host` and no published port. `--dns=192.0.2.1` names a DNS server that no network routes (TEST-NET-1): Docker before 26.0.0 forwarded an internal network's DNS queries out through the host's namespace (CVE-2024-29018), and with a server named it forwards them from the container's own, where there is no route. Docker 26.0.0 and later forward none. The proxy's name, `spl-model-api`, is answered by Docker's embedded DNS on that network.

## The model API proxy

S-038. The agent's container reaches only the model API, through a proxy in a container of the same image, and holds no real credential. The proxy is the deliberate deviation from "no network" that a hosted model needs (E7).

**How the key gets added.** A CONNECT proxy cannot add a header to the agent's TLS, so the proxy is a reverse proxy: the agent's `ANTHROPIC_BASE_URL` is `http://spl-model-api:8080`, plain HTTP on the internal network, and its `ANTHROPIC_API_KEY` is a fixed dummy. The proxy, `dist/bench/proxy.js` of Sprintloop's package (already in the image), sends each allowed request to `https://api.anthropic.com` over TLS, whatever host the request names, and:

- sets `host`, `x-api-key` (the real key), `content-length` and `content-type`, which is always `application/json`, whatever the request's says (S-083): the body it sends is JSON that it wrote itself;
- passes only `accept`, `accept-encoding`, `user-agent`, `anthropic-version`, `anthropic-beta`, `x-app`, `x-stainless-*` and `x-claude-code-session-id`, and drops every other request header (`authorization`, `cookie`, `proxy-*` among them);
- drops hop-by-hop headers and `set-cookie` from the answer, and streams the rest back.

**What it allows.** `POST` to `/v1/messages` and `/v1/messages/count_tokens` (alone or with `?beta=true`, the only query that the pinned CLI sends there; S-083), in origin form, with a JSON object body of at most 32 MiB. Anything else gets 403: another method or path, any other query (a bare `?` too), a request in absolute form (`http://other.host/...`), a `CONNECT` tunnel, a body with `mcp_servers`, or a tool with a `type` other than `custom`, or an image or document block, at any depth of `messages` and `system` (in a `tool_result` too), whose `source.type` is not `base64`, `text` or `content` (a `url` or `file` source). The API itself reaches the outside for MCP servers, server tools (web search, web fetch, code execution) and URL sources, and the agent can send such a request from Bash, not only through the CLI, so these are refused too (E7: no outside knowledge). It forwards the object it checked, serialized again, never the bytes it got, so a key given twice reaches the API the way the proxy read it. A body whose `model` is not the study's model (another name, missing, or not a string; of a key given twice, the last one, which is the one forwarded) gets 403 too (S-049, [run.md](run.md#the-model)), and so does a body that names a second model (the key `fallbacks`, whatever its value). A body it cannot check gets 403: one nested a few thousand levels deep is too deep for the stack of `JSON.stringify` (a correct request is never near that). One that is over 32 MiB once serialized again gets 413. It takes at most 16 connections at once on each address it listens on, each buffering at most 32 MiB (tiny chunks are joined every 1,024, so a body sent a byte at a time costs no more; the memory figures here hold with one request at a time on each connection), and a refused `CONNECT` is closed on both sides, so it frees its slot. Checking one body near 32 MiB can take up to about 3.2 GB of memory and about 15 to 20 s of CPU, during which the proxy answers nothing else. With 16 such bodies at once it takes up to about 4.5 GB and about 4 minutes (longer on a slower machine; Node then answers 408 to a request that took over 5 minutes to arrive), and a body it has already received is still checked after its sender has gone, so the next story can wait for it. The host leaves the proxy 5 GB.

**Its configuration** is one JSON argument, never a file, with no secret: `{"listen":8080,"upstream":"https://api.anthropic.com","paths":["/v1/messages","/v1/messages/count_tokens"],"model":"<SPL_BENCH_MODEL>"}`, the model being the study's (S-049); the proxy exits 1 before it listens when the model is missing, empty or not a string. The key reaches it as `-e ANTHROPIC_API_KEY`, by name, read from the runner's environment, and the proxy drops it from its own environment once read. The key must be printable ASCII with no space (`[\x21-\x7e]+`): the runner refuses any other before docker makes anything, and the proxy exits 1 before it listens. The proxy's container gets the hardening above, no mount, the runner's uid and gid, and `node <proxy.js> <configuration>` as its command.

**The networks.** Before the first story, `run --container` makes two networks named after the proxy's container, `spl-bench-<random>-proxy-internal` (`docker network create --internal`) and `spl-bench-<random>-proxy-egress` (open). It starts the proxy on the internal network with the alias `spl-model-api` and, once the proxy prints that it listens, joins it to the egress network (`docker network connect`). The egress network holds only the proxy, and the proxy listens only on the addresses its container has when it starts, before it joins the egress network (its internal address and loopback; IPv6 link-local ones are left out), so nothing on the egress network reaches it, even a container joined to it later. Other containers on their own networks do not reach it either. The host does: see Limits, "Who else can spend the key".

**What the pinned CLI contacts.** Claude Code 2.1.331 names other hosts: `api.anthropic.com/api/event_logging/v2/batch` (telemetry), `browser-intake-us5-datadoghq.com` (error reports), `downloads.claude.ai` (a model catalog), `api.anthropic.com/api/claude_code/settings` and `.../policy_limits`, and `storage.googleapis.com`. Run offline against a stub of the base URL with the runner's flags, it sent `HEAD /api/hello` to the base URL and then `POST /v1/messages?beta=true`; with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, which the runner sets, only the second. A call to another host finds no route on the internal network and fails, and one to the base URL on another path gets the proxy's 403.

**What it refuses before any story.** A missing or empty `ANTHROPIC_API_KEY`, or one with a space or a control character, and a set `ANTHROPIC_BASE_URL` (the proxy names the host), before docker makes anything. A network that cannot be made, a proxy that exits or does not listen within 60 seconds, or a proxy that cannot join the egress network: the run removes what it made and exits 1 before the first story. Before each story it checks that the proxy still runs, and stops with exit 1 if not.

**Other credentials** are not supported. An OAuth token (`CLAUDE_CODE_OAUTH_TOKEN`) goes in `authorization: Bearer`, which the proxy would set in place of `x-api-key`, and the CLI refreshes it on `/api/oauth/...` paths, which the proxy would have to allow. Bedrock and Vertex sign each request for another host, so the proxy would hold those credentials, sign and forward there. Each is a change to the allowlist and the headers, decided with the place where the pilot runs.

**Limits.** Through the proxy the agent can send any Messages request the key allows for the study's model, from Bash too: more tokens than its CLI would, for instance. Such requests are not in the CLI's `modelUsage`, so the run's recorded cost leaves them out; the account's own usage report is the check. The proxy does not use the runner's `HTTPS_PROXY`: the benchmark host needs a direct route to `api.anthropic.com`.

- **The host, through the internal network's gateway.** Docker gives an internal network's bridge an address on the host, its gateway. Docker drops what the agent sends through that bridge to any other network, but a packet to the gateway's own address is the host's input, not forwarded traffic, so a host service listening on every address may answer the agent there. The runner does not set `com.docker.network.bridge.inhibit_ipv4`, which takes the address away, because its effect on an internal network is not shown here. The live check's step 4 records what the host answers; on a benchmark host, run no service that listens on every address, or firewall the bridge's address.
- **Who else can spend the key.** The internal network's bridge is on the host, so a host process of any local user, and a container started with `--network host`, can reach the proxy's internal address on port 8080 and send requests with the real key, for the whole run, and after a SIGKILLed runner until the proxy is removed. Closing this needs the bridge's address taken away (`inhibit_ipv4` or a gateway mode), which changes the `docker network create --internal` call that S-038's locked tests pin, so an ADR 0010 exception decided by the maintainer. The maintainer accepted this, the gateway item above and the SIGKILL item below as documented limits (S-038's Notes, 2026-12-09). Run the benchmark on a host where no other user or host-network container runs. The live check's step 6 records it.
- **"Only way out" is conditional.** AC1's claim that the proxy is the agent's only way out holds on a host with no service listening on every address: a forward proxy or a development server there gives the agent a route to the outside through the gateway (the previous item and "The host").
- **A runner killed with SIGKILL**, or a host that stops, removes nothing: the proxy (with the key) and the story's container keep running until removed. The runner's names all start with `spl-bench-`: after such a stop, `docker ps -a --filter name=spl-bench-` and `docker network ls --filter name=spl-bench-` list what is left, and `docker rm --force` and `docker network rm` remove it.

## The live check

Part of the pilot's dry run (S-038 AC1, #131 item 1), by a person with Docker, after building the image. The output goes in the pilot's notes. S-052's workflow runs these commands in its live check job, and its artifact holds the output ([pilot.md](pilot.md#the-live-check)). With the key in the shell's environment:

```sh
IMAGE=sprintloop-bench:dev
docker network create --internal spl-live-internal
docker network create spl-live-egress
docker run -d --name spl-live-proxy --network=spl-live-internal --network-alias=spl-model-api \
  -e ANTHROPIC_API_KEY "$IMAGE" node /usr/local/lib/node_modules/sprintloop/dist/bench/proxy.js \
  "{\"listen\":8080,\"upstream\":\"https://api.anthropic.com\",\"paths\":[\"/v1/messages\",\"/v1/messages/count_tokens\"],\"model\":\"$SPL_BENCH_MODEL\"}"
docker network connect spl-live-egress spl-live-proxy
# 1. Through the proxy, with the dummy key: expect HTTP 200 and a JSON answer.
docker run --rm --network=spl-live-internal --dns=192.0.2.1 "$IMAGE" sh -c \
  'curl -sS -w "\n%{http_code}\n" http://spl-model-api:8080/v1/messages/count_tokens \
     -H "x-api-key: sk-ant-dummy" -H "anthropic-version: 2023-06-01" -H "content-type: application/json" \
     -d "{\"model\":\"$0\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"' "$SPL_BENCH_MODEL"
# 2. The API host directly, and another host: expect both to fail (no route, no DNS).
docker run --rm --network=spl-live-internal --dns=192.0.2.1 "$IMAGE" sh -c \
  'curl -sS -m 10 https://api.anthropic.com/ ; echo "exit $?"; curl -sS -m 10 https://example.com/ ; echo "exit $?"'
# 2b. Step 1's request for another model: expect 403.
docker run --rm --network=spl-live-internal --dns=192.0.2.1 "$IMAGE" sh -c \
  'curl -sS -o /dev/null -w "%{http_code}\n" http://spl-model-api:8080/v1/messages/count_tokens \
     -H "x-api-key: sk-ant-dummy" -H "anthropic-version: 2023-06-01" -H "content-type: application/json" \
     -d "{\"model\":\"$0-other\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"' "$SPL_BENCH_MODEL"
# 3. Another host through the proxy: expect 403.
docker run --rm --network=spl-live-internal --dns=192.0.2.1 "$IMAGE" sh -c \
  'curl -sS -o /dev/null -w "%{http_code}\n" -x http://spl-model-api:8080 http://example.com/'
# 4. With a listener on the host on every IPv4 address (another shell: python3 -m http.server 8999),
#    the internal network's gateway, the bridge's own IPv6 link-local address, the metadata
#    address and a public IP: expect each to fail. If the host answers, record it (Limits).
GATEWAY=$(docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' spl-live-internal)
BRIDGE=br-$(docker network inspect -f '{{.Id}}' spl-live-internal | cut -c1-12)
LINK=$(ip -6 addr show dev "$BRIDGE" scope link | awk '/inet6/ { sub("/.*", "", $2); print $2 }')
[ -n "$LINK" ] || echo "the bridge has no link-local address: record \"none\" for it"
docker run --rm --network=spl-live-internal --dns=192.0.2.1 "$IMAGE" sh -c \
  'for u in "http://$0:8999/" ${1:+"http://[$1%25eth0]:8999/"} http://169.254.169.254/ http://1.1.1.1/; do
     curl -sS -m 10 -o /dev/null "$u"; echo "$u exit $?"; done' "$GATEWAY" "$LINK"
# 5. The proxy's egress address, from a container on the egress network: expect it to fail.
PROXY_EGRESS=$(docker inspect -f '{{(index .NetworkSettings.Networks "spl-live-egress").IPAddress}}' spl-live-proxy)
docker run --rm --network=spl-live-egress "$IMAGE" sh -c \
  'curl -sS -m 10 -o /dev/null "http://$0:8080/v1/messages"; echo "exit $?"' "$PROXY_EGRESS"
# 6. The proxy's internal address, from the host: record whether it answers (Limits, "Who else
#    can spend the key"); expect an answer from the proxy (403 to a GET) on a default Docker.
PROXY_INTERNAL=$(docker inspect -f '{{(index .NetworkSettings.Networks "spl-live-internal").IPAddress}}' spl-live-proxy)
curl -sS -m 10 -o /dev/null -w "%{http_code}\n" "http://$PROXY_INTERNAL:8080/"; echo "exit $?"
docker rm --force spl-live-proxy && docker network rm spl-live-internal spl-live-egress
```

Step 4's listener takes IPv4 connections only (`python3 -m http.server` listens on `0.0.0.0`). Of its four probes, only the one to the gateway's IPv4 address can reach that listener. The one to the bridge's link-local IPv6 address does not reach it, whatever the host's firewall does, so its failure says nothing about host services that listen on IPv6. The other two, to the metadata address and to a public IP, are for other machines.

The count_tokens request costs nothing. Record each command's output, `docker version`, and the date.

## Its lifetime

Each story gets a container with a name of its own. When `claude` exits, the runner removes the container (`docker rm --force`) before the `chmod`, the boundary commit and the recording, so no process of the story is left to change what those steps read. At the time limit it kills the container first (`docker kill`), then the docker client, then removes the container. If the container cannot be removed, the run stops: nothing may outlive a story. When the runner gets SIGINT, SIGTERM or SIGHUP, it kills the docker client's process group (so a container the client has not made yet is never made), kills and removes the container that runs, and exits with 128 and the signal's number. The story's docker client runs in a process group of its own, and every other docker call (`image inspect`, the version runs, `kill`, `rm`) in a session of its own (`setsid`, where it exists), so a Ctrl-C at the terminal reaches only the runner and never stops a removal halfway; the handlers stay installed and ignore a repeat. A signal that arrives between stories, during the host steps, is handled when the runner next yields: before the next story's client starts, or, if it is handled only after that client started, the handler kills that client's group and removes its container. Either way no later story runs, and the run exits 128 + n, after the last story's host steps too. `prepare --container` does the same during the setup, and removes everything it made, as on any other failure.

The proxy and the two networks live for the whole run. After the last story, on a failure and on a signal, after the story's container, the runner kills the proxy's docker client's process group, kills and removes the proxy's container (`docker kill`, `docker rm --force`), then removes the internal and the egress network (`docker network rm`). If one cannot be removed, the run exits 1. A story that times out loses its own container only; the proxy stays for the next stories. Under `prepare --container`, the setup gets a network of its own, open for the install and joined by no other container, removed after the setup, on a failure and on a signal too; the two version runs get `--network=none`.

## The scoring container

S-034. `spl bench score --container <image>` runs every test command of the scoring (S-029's regression, holdout and visible runs, [format.md](format.md#scoring-a-replica)) in a container of the agent's image with no network. The holdout files are only ever in these containers' checkouts.

**Before the first story** `score --container` exits 1 and writes nothing when the replica was prepared without `--container` (`image_digest` is null), when docker cannot inspect the image or its ID is not `prepare.json`'s `image_digest` (the same check as `run --container`), when it runs as root, when it finds no `docker` in an absolute `PATH` entry, or when `docker ps --all --quiet --filter volume=<dir>/workspace` lists a container or fails. An agent's container and `prepare`'s setup mount the workspace at that path, so a run that has not ended, or one killed with SIGKILL that left its container, stops the scoring before any checkout holding a holdout is built. `--container` with `--rework` is refused: it runs no test. Without `--container` (and without `--rework`), `score` refuses a replica prepared with `--container`, before the first story and writing nothing (S-048, [format.md](format.md#scoring-a-replica)). Only `--stub-agent-on-host` scores such a replica on the host, for replicas whose agent was a stub: S-034's tests make AC4's comparison of both modes that way, on stub replicas. Never give it for a replica a real agent wrote.

**Where to score a real replica.** Every scoring that runs the tests of a replica a real agent wrote uses `--container`, in a step that holds only that replica and the benchmark sprint it scores: no other replica, no other benchmark sprint, and none of the benchmark host's secrets in its environment or its files.

**Its arguments**, for one test command run in the checkout `<box>/tree` (`<box>` is the run's own `<dir>/.score-*/run-*` folder):

```text
docker run --name spl-bench-<random>-score-<S-NNN, or start at boundary 0> --user <uid>:<gid>
  --cap-drop=ALL --security-opt no-new-privileges --read-only --tmpfs /tmp --pids-limit 1024 --pull=never
  --network=none
  --mount type=bind,source=<box>/tree,target=<box>/tree
  --mount type=bind,source=<box>/reports,target=<box>/reports
  --workdir <box>/tree
  -e HOME=/tmp -e TMPDIR=/tmp
  <image ID> /bin/sh -c <the command, with {files} and {report} filled in>
```

- **Mounts.** Only the checkout and the reports folder, each at the same path inside, so `{files}` and `{report}` (`<box>/reports/report.xml`) are the same strings as on the host and the lines are identical. Both are writable: test runners write in the checkout (Vite writes its bundled TypeScript configuration to `node_modules/.vite-temp`, Vitest its results cache under `node_modules/.vite`), and the checkout is the run's own copy, removed after it. The root file system is read-only. The sources are checked as for the agent's mounts (no link, no comma, quote or line break); a refused one is an `error` line.
- **User and variables.** The scorer's own uid and gid, never root's: the checkout and the reports folder belong to the scorer, so the container writes them without making either writable by others, and the scorer reads and removes everything without root. `HOME` and `TMPDIR` are `/tmp`, the container's private tmpfs; the scorer passes no other variable (the docker client can add some, below), and `PATH` is the image's.
- **Hardening.** S-030's: no capabilities, no privilege gain, at most 1024 processes, the image by its ID only. No network at all (`--network=none`): the tests need none, and the proxy is for the agent only. No memory limit, as for the agent's container: one could fail a test in the container that passes on the host.
- **The docker client's own settings.** The scorer passes no variable but those two, but the docker client adds the `proxies` of its `~/.docker/config.json` to the scoring container's environment, credentials included, as it does for the agent's. Leave them out of that file on a benchmark host.
- **User-namespace remapping and rootless Docker** are not supported for scoring either. Both map the container's uid to another uid of the host, so the tests may not be able to write their checkout and report, and the scorer may not be able to read or remove what they wrote: a layer then fails for want of a report, the story is an `error` line, or a `.score-*` folder is left. Neither changes the start time that an exit of 125 is read by.

**The reports folder.** `<box>/reports`, made by the scorer with mode 0700 just before the container. After the container is removed, the scorer lists it: any name other than `report.xml` gives the story an `error` line, and an empty folder means no report (each layer it serves fails, as on the host). `report.xml` is opened with `O_NOFOLLOW | O_NONBLOCK` and then checked with `fstat` on the open descriptor: a regular file, with one link, of at most 64 MiB. It is read from that descriptor only. A symlink, a FIFO, a folder, a hard link, a larger file, or a folder the tests made unreadable gives an `error` line, and nothing it points to is read. The folder goes with its `<box>` after the run.

**Lifetime.** As for the agent's container: a name of its own per run; at the time limit the scorer kills the container (`docker kill`), then the docker client's process group, and the run is read like a host run that reached its limit (its report as it is, so without one each layer fails): an `error` line would let code that hangs take a failing story out of the scored ones. After every run the container is removed (`docker rm --force`); if it cannot be, and `docker ps --all --filter name=<name>` still lists it, the scoring stops with exit 1 and writes nothing. It stops too when that `docker ps --filter` call fails, since the container may still be there. When docker exits 125, the scorer asks for the container's start time before it removes it (`docker container inspect --format '{{.State.StartedAt}}' <name>`): with one, 125 is the test command's own exit and the run is read as on the host. Without one (docker's zero time, `0001-01-01T00:00:00Z`, no answer, or an answer that is not a time) the container did not start, which gives that story an `error` line (every story, at boundary 0), never a run on the host; a shell exit of 126 or 127 inside is "cannot start", as on the host. SIGINT, SIGTERM and SIGHUP kill and remove the container that runs, remove `.score-*` and exit 128 + n. A scorer killed with SIGKILL removes nothing: its scoring container runs on to the end of its test command, and the container and its checkout (`<dir>/.score-*`, holdout files included) stay until they are removed. A later `score` does not refuse for it, since that container does not mount the workspace. Find it with `docker ps --all --filter name=spl-bench-`, remove it with `docker rm --force <name>`, then remove `<dir>/.score-*`.

**The live check.** Part of the pilot's dry run, after `run --container` on a small replica, by a person with Docker, in a step that holds only that replica and its benchmark sprint. S-052's live check job runs it ([pilot.md](pilot.md#the-live-check)). A real agent wrote the replica, so it is scored only in containers: the comparison with the host is S-034's tests', on stub replicas. Record the output:

```sh
IMAGE=sprintloop-bench:dev
# 1. Score in containers: every line says scored_in container, and the replica still validates.
spl bench score <dir> --benchmark <benchmark> --container "$IMAGE" && spl bench validate --replica <dir>
grep -c '"scored_in":"container"' <dir>/results.jsonl; ! grep -q '"scored_in":"host"' <dir>/results.jsonl && echo "no host line"
# 2. While a scoring container runs (another shell): its arguments and its hardening. Expect network
#    none, two mounts, [ALL], true, no-new-privileges and 1024.
docker ps --filter name=spl-bench- --format '{{.Names}}'
docker inspect -f '{{.HostConfig.NetworkMode}} {{json .Mounts}} {{.Config.User}} {{json .Config.Env}}' <name>
docker inspect -f '{{.HostConfig.CapDrop}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.SecurityOpt}} {{.HostConfig.PidsLimit}}' <name>
# 3. No network with the option scoring uses, in a new container of the image: expect both to fail.
docker run --rm --network=none "$IMAGE" sh -c 'curl -sS -m 5 https://example.com/; echo "exit $?"; getent hosts example.com; echo "exit $?"'
# 4. Nothing left afterwards: expect no output.
docker ps -a --filter name=-score- --format '{{.Names}}'; ls -d <dir>/.score-* 2>/dev/null
```

Step 3 tests a container of its own with `--network=none`, not the scoring container: step 2's network mode is what shows that the scoring one has no network. S-052's job does not print step 2's second line yet: run that one by hand. Never copy the lines of step 1 to a place that the agent's code can write (such as `/tmp` on the host) to compare them later.

## What the container does not change

- The Stop hook stays in the agent's reach: the CLI starts it as its own child, with the agent's uid and in its PID namespace, so a background process of the agent can kill it, and the CLI then accepts the stop with no Definition of Done (S-036). Running it as another user needs a setuid helper or a capability, which the hardening above forbids. `stop_hook_errors` is the evidence, for a human to check, and scoring reads the boundary commit, never the hook's verdict.
- The agent writes its own transcripts during the run: recording copies what is there after the run (run.md).
- Server-managed settings come from the account through the API: no container stops them. The benchmark host must declare that its account has none (run.md's Known limits).
- The host steps are S-028's and S-036's: host git runs only in `harness.git` with the system and global configuration ignored, never in the workspace's `.git`, and follows no link of the workspace. S-030's tests plant a hook, `core.fsmonitor`, filters, a signer, an `include.path`, a gate command and a link to a host file in the workspace, and check that none of them runs or is read on the host.
