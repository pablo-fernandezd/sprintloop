# Running the pilot in GitHub Actions

S-052. The pilot runs in GitHub Actions of the private benchmark repository, `sprintloop-bench`, with the API key as that repository's secret (E7, "Maintainer decisions on the pilot"). The workflow is `bench/actions/spl-bench.yml` in Sprintloop, where GitHub does not run it, so that the paper's study can be rerun from the public repository. A person copies it, starts each run and checks the budget. **No agent starts a run**: every run is a real model run that spends the key, and the maintainer is told before any pilot run starts.

## Set up the benchmark repository once

1. Copy `bench/actions/spl-bench.yml` from the Sprintloop commit the pilot uses to `.github/workflows/spl-bench.yml` of `sprintloop-bench`, unchanged. Its `uses:` lines are pinned by commit SHA, the same pins as Sprintloop's own CI.
2. In that repository's settings, under Secrets and variables, then Actions:
   - the secret `ANTHROPIC_API_KEY`: the API key. Only three steps get it in their environment: the sprint's `spl bench run`, the live check's one-story `spl bench run` and the live check's proxy step. `run --container` hands it only to the proxy's container ([container.md](container.md#the-model-api-proxy)). It must be printable ASCII with no space;
   - the variable `SPL_BENCH_MODEL`: the study's model, by its full name ([run.md](run.md#the-model)). It is a variable, not an input, so every run of the study names the same model without anyone typing it;
   - the variable `SPL_BENCH_REVIEW_ROUNDS`: the most review rounds of each story under `full`, from 1 to 100 (`prepare --review-rounds`). `baseline` has none, so its runs pass 0.
3. Each benchmark sprint is a folder of that repository holding its `benchmark.yaml` ([format.md](format.md)). Its `repository.url` must be reachable without credentials (a public URL, or a path or bundle inside the folder): the checkout keeps no token.

## Start a run

In the repository's Actions tab, choose "Sprintloop benchmark", then "Run workflow", and fill in:

| Input | What | Checked before anything runs |
| --- | --- | --- |
| `benchmark` | The benchmark sprint's folder, relative to the repository's root | Parts that start with a letter or a digit (no absolute path, no `.` or `..` part), at most 200 characters; every part a folder, not a link; a regular `benchmark.yaml` in it |
| `condition` | `baseline` or `full` | One of the two |
| `replica` | The replica's number | A whole number from 1 to 99 |
| `sprintloop_commit` | The Sprintloop commit to install | 40 lower-case hex characters, and the checkout's `HEAD` is that commit |
| `live_check` | Run the live check instead of a sprint run | Off by default |

The variables are checked in the same first step: `SPL_BENCH_MODEL` by the runner's rule for a full name, `SPL_BENCH_REVIEW_ROUNDS` under `full`. A run that fails a check stops before anything is installed or run. Only one run of the workflow runs at a time (its `concurrency` group); a second one waits.

The `gh` command line does the same: `gh workflow run spl-bench.yml -f benchmark=<folder> -f condition=full -f replica=1 -f sprintloop_commit=<sha>`.

### A sprint run

With `live_check` off, the `sprint` job installs Sprintloop at the commit (`npm ci`, `npm run build`), builds the agent's image with `bench/container/build.sh` (a step without the key), writes `runner.json`, then runs `spl bench prepare --container`, `run --container`, `score --container`, `score --rework` and `summary --model "$SPL_BENCH_MODEL"`. No story's tests run on the host: `score` runs them in scoring containers, and `score --rework` runs none. A run takes at most six hours (`timeout-minutes: 360`, the limit of a hosted runner), so a benchmark sprint with its review rounds must fit in that.

### The live check

With `live_check` on, the `live-check` job runs instead, on a benchmark sprint of exactly one story (it refuses any other before the key is used). It is the pilot's dry run, which replaces the manual step of #131 item 1: so it is a real model run too, the pilot's first, and runs once before the first stage, not with every sprint run. It runs, and records:

- #131 item 1's checks: `build.sh` builds, the image store, the container's uid with no passwd entry (the CLI and git work), tini as PID 1 reaping an orphan, then `prepare --container` and `run --container` on the one story, and the image ID that `prepare.json` records next to the one `run` compares;
- [container.md](container.md#the-live-check)'s live check of the proxy (steps 1 to 6), with the key passed to the proxy's container by name only;
- container.md's live check of the scoring container (steps 1 to 4);
- the story's cost.

Whether the live check's cost counts toward the first stage's cap is asked when the maintainer is told before that run.

## Where the records land

Each run uploads one artifact, `spl-bench-sprint` or `spl-bench-live-check`, on the run's page in the Actions tab (`gh run download <run id>` also fetches it). It is uploaded after a failed step too, so a run that stopped still leaves its cost. Download it after every run: GitHub keeps artifacts for the repository's retention period only.

| File | Sprint run | Live check |
| --- | --- | --- |
| `runner.json` | yes | yes |
| `prepare.json`, `runs/S-NNN/manifest.json`, `results.jsonl` | yes | yes |
| `records/ledger.jsonl` (the replica's `records/.sprint/ledger.jsonl`) | yes | yes |
| `summary.md` (`spl bench summary --model --format md`) | yes | no |
| `live/image.txt`, `live/proxy.txt`, `live/score.txt` | no | yes |
| `cost.json` | no | yes |

Nothing else: never the workspace, the agent's configuration folders, `harness.git`, `deps` or `node_modules`. Each file is copied only if it is a regular file, never through a link.

`cost.json` gives each story's cost and their sum, `total_usd`: the sum of the three roles of the line's `review.by_role` (writer, reviewer, rework) when it has them, otherwise its `cost_usd`, and `null` when one of them is unknown.

## The runner and the resource band

Every job runs on the runner label `ubuntu-24.04`, set once in the workflow: that label is the study's resource band, the same for every condition and replica. Resources alone move a coding benchmark's score (S-052's Notes), so `runner.json`, written before the first `spl bench` step, records what each run got:

| Field | What |
| --- | --- |
| `runner_label` | The label above |
| `cpus` | `nproc` |
| `memory_bytes` | `MemTotal` of `/proc/meminfo`, in bytes |
| `docker_client`, `docker_server` | `docker version`'s client and server versions |
| `image_id` | The agent's image ID (`docker image inspect`), the one `prepare.json` records |
| `cli_version` | `claude --version` in the image: the pinned CLI |

The containers get no CPU or memory limit ([container.md](container.md)); the preregistration claims no difference smaller than the noise between replicas of one condition.

## The budget's stop rule

No runner enforces the first stage's cap. After **each sprint run**, the person running the pilot downloads its artifact and adds up the cost of every run so far: for each line of `results.jsonl`, the three roles of `review.by_role` (`writer`, `reviewer` and `rework`, each with its `cost_usd`) when the line has them, because the top-level `cost_usd` is the writer's first run only (E7, #194). They stop at the cap and tell the maintainer. The cap itself is the maintainer's decision, recorded in E7, never in this repository's workflow.
