# Running the pilot in GitHub Actions

S-052. The pilot runs in GitHub Actions of the private benchmark repository, `sprintloop-bench`, with the API key as that repository's secret (E7, "Maintainer decisions on the pilot"). The workflow is `bench/actions/spl-bench.yml` in Sprintloop, where GitHub does not run it, so that the paper's study can be rerun from the public repository. A person copies it, starts each run and checks the budget. **No agent starts a run**: every run is a real model run that spends the key, and the maintainer is told before any pilot run starts.

## Set up the benchmark repository once

1. Copy `bench/actions/spl-bench.yml` from the Sprintloop commit the pilot uses to `.github/workflows/spl-bench.yml` of `sprintloop-bench`, unchanged. Its `uses:` lines are pinned by commit SHA, the same pins as Sprintloop's own CI.
2. Before the key is set, the maintainer prepares four things:
   - **A key made only for the pilot.** Create it in a workspace of its own in the API console, and give that workspace a spend limit equal to the stage's cap where the console offers one. No other work uses that key or that workspace, so the console's usage report for it is the pilot's spend ([the budget's stop rule](#the-budgets-stop-rule)). Replace the key after each stage: delete the old one in the console, and set the new one as the secret below.
   - **No agent session holds write access to the repository while the key is set.** The maintainer removes the benchmark repository from the Claude GitHub App's repository access (GitHub's settings, Applications, Claude, Configure, Repository access), and from any other agent token's, before setting the key, and gives the access back only after deleting the secret at the end of the stage.
   - **`main` is the benchmark repository's default branch.** Runs start from it, and the workflow file is copied to it.
   - **Why the previous points matter.** On GitHub Free, a private repository owned by a user has no environment secrets, deployment branches or required reviewers (GitHub's documentation on [deployments and environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)), so the key is a repository secret that any workflow on any branch of the repository can read, and no approval stands before a run. The workflow names no environment for the same reason.
3. Under Secrets and variables, then Actions:
   - the secret `ANTHROPIC_API_KEY`, as a repository secret: the pilot's key. Only three steps get it in their environment: the sprint's `spl bench run`, the live check's one-story `spl bench run` and the live check's proxy step. `run --container` hands it only to the proxy's container ([container.md](container.md#the-model-api-proxy)). It must be printable ASCII with no space;
   - the variable `SPL_BENCH_MODEL`: the study's model, by its full name ([run.md](run.md#the-model)). It is a variable, not an input, so every run of the study names the same model without anyone typing it;
   - the variable `SPL_BENCH_REVIEW_ROUNDS`: the most review rounds of each story under `full`, from 1 to 100 (`prepare --review-rounds`). `baseline` has none, so its runs pass 0.
4. Each benchmark sprint is a folder of that repository holding its `benchmark.yaml` ([format.md](format.md)). Its `repository.url` must be reachable without credentials (a public URL, or a path or bundle inside the folder): the checkout keeps no token.

## Start a run

In the repository's Actions tab, choose "Sprintloop benchmark", then "Run workflow", and fill in:

| Input | What | Checked before anything runs |
| --- | --- | --- |
| `benchmark` | The benchmark sprint's folder, relative to the repository's root | Parts that start with a letter or a digit (no absolute path, no `.` or `..` part), at most 200 characters; every part a folder, not a link; a regular `benchmark.yaml` in it |
| `condition` | `baseline` or `full` | One of the two |
| `replica` | The replica's number | A whole number from 1 to 99 |
| `sprintloop_commit` | The Sprintloop commit to install: a commit of Sprintloop's `main` | 40 lower-case hex characters, and the checkout's `HEAD` is that commit |
| `live_check` | Run the live check instead of a sprint run | Off by default |

The variables are checked in the same first step: `SPL_BENCH_MODEL` by the runner's rule for a full name, `SPL_BENCH_REVIEW_ROUNDS` under `full`. A run that fails a check stops before anything is installed or run.

The workflow does not check that `sprintloop_commit` is on Sprintloop's `main`: any commit of the repository passes, an unmerged pull request's head included, and that code runs on the runner and in the image. The person starting the run copies the SHA from `main`'s history, and every run of the pilot uses the same one.

Only one run of the workflow runs at a time (its `concurrency` group, with `cancel-in-progress: false`): a second one waits for the first. GitHub keeps only one waiting run per group, so a third dispatch while the second waits cancels the second. Start the next run after the previous one ends.

The `gh` command line does the same: `gh workflow run spl-bench.yml -f benchmark=<folder> -f condition=full -f replica=1 -f sprintloop_commit=<sha>`.

### A sprint run

With `live_check` off, the `sprint` job installs Sprintloop at the commit (`npm ci`, `npm run build`), builds the agent's image with `bench/container/build.sh` (a step without the key), writes `runner.json`, then runs `spl bench prepare --container`, `run --container`, `score --container`, `score --rework` and `summary --model "$SPL_BENCH_MODEL"`. No story's tests run on the host: `score` runs them in scoring containers, and `score --rework` runs none. No install script runs on the host (`npm ci --ignore-scripts`): the build is `tsc`.

### How long a run may take

A hosted runner stops a job at six hours, and both jobs have `timeout-minutes: 360`. Each long step has a limit of its own below that, so that a run which reaches one still collects and uploads its records and their cost: `spl bench run` 230 minutes, `score --container` 60, the image build 30, `prepare` 20, the collect step 15 and the upload 20. From `run` to the upload the limits add up to less than 360 minutes; the steps before `run` usually take minutes. A benchmark sprint must fit `run`'s 230 minutes.

`score` runs 1 + 4 × the stories test commands (the regression command at boundary 0, then four checkouts for each story), each cut at its `--timeout`. A step before it reads the number of stories from `benchmark.yaml` and passes `--timeout` = the scoring step's 60 minutes divided by that number of commands, at most 600 seconds: 600 for one story, 400 for two, 171 for five. A benchmark sprint whose stories would get less than 60 seconds a command (15 stories or more) is not scored in the run: its replica is kept to be scored again with a longer timeout. [run.md's "The longest a story can take"](run.md#review-rounds) gives one story's ceiling: its writer run, its review rounds with their Definition of Done commands, and its rework runs, about 9 hours with the defaults and 3 rounds, so no sprint fits at the ceiling. Plan on the typical length: if each run (a writer, review or rework run) takes about 10 minutes, a story with two review rounds takes about 40 minutes (writer, two reviews, one rework, and their Definition of Done commands), so about five stories fit. A run stopped at 230 minutes keeps the stories that finished; the rest have no manifest.

### The live check

With `live_check` on, the `live-check` job runs instead, on a benchmark sprint of exactly one story (it refuses any other before the key is used). It is the pilot's dry run, which replaces the manual step of #131 item 1: so it is a real model run too, the pilot's first, and runs once before the first stage, not with every sprint run. It runs, and records:

- #131 item 1's checks: `build.sh` builds, the image store, the container's uid with no passwd entry (the CLI and git work), tini as PID 1 reaping an orphan, then `prepare --container` and `run --container` on the one story, and the image ID that `prepare.json` records next to the one `run` compares;
- [container.md](container.md#the-live-check)'s live check of the proxy (steps 1 to 6), with the key passed to the proxy's container by name only;
- container.md's live check of the scoring container (steps 1 to 4);
- the story's cost.

It runs on the same label, with the same 230-minute limit on the story's run, and the same sizing of the scoring's `--timeout` (600 seconds for its one story).

The probes record what they see; they do not fail the job when a probe that should fail succeeds. Only a setup that cannot be made (the networks, the proxy), the scoring (`score --container` or `validate --replica` failing) or a failed `spl` step fails it. So after the live check, the person compares each of `live/image.txt`, `live/proxy.txt` and `live/score.txt` with [container.md](container.md#the-live-check)'s "expect" comments and #131 item 1's list, attaches the files to #131, and starts the first stage only when each one says what it should.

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
| `replica.tar` | only when scoring failed or was cut | only when scoring failed or was cut |

Nothing else: never the workspace, the agent's configuration folders, `harness.git`, `deps` or `node_modules`, except in `replica.tar`. Each file is copied only if it is a regular file, never through a link.

`replica.tar` is written only when the scoring step started and did not finish: `score` or (in the live check) `validate --replica` failed, the step's limit cut it, or the sprint was too big to score in the run. It holds the whole replica folder, `spl-replica/`: `prepare.json`, `harness.git`, `deps/`, `runs/`, the workspace and the records. `tar` stores a link as a link and reads nothing through it. It can be large: it counts toward the account's storage for Actions artifacts, so delete the artifact once it is downloaded.

### Scoring again

`score` writes `results.jsonl` only once it has scored every story, so a cut scoring step leaves none. To score the kept replica, on a machine with Docker and the same Sprintloop commit, build the agent's image with `bench/container/build.sh` (`score` refuses an image whose ID is not the one `prepare.json` records, so a rebuild that gives another ID cannot score it), then:

```sh
tar --extract --file replica.tar
spl bench score spl-replica --benchmark <benchmark folder> --container <image> --timeout <seconds>
spl bench score spl-replica --benchmark <benchmark folder> --rework --timeout <seconds>
```

with the benchmark sprint's folder from the same commit of the benchmark repository, and a `--timeout` long enough for the slowest test command. Then `spl bench summary` as in the run. A replica scored again is still scored in containers, never on the host.

`cost.json` gives each story's cost and their sum, `total_usd`: the sum of the three roles of the line's `review.by_role` (writer, reviewer, rework) when it has them, otherwise its `cost_usd`, and `null` when one of them is unknown.

## The runner and the resource band

Every job runs on the runner label `ubuntu-24.04`, set once in the workflow: that label is the study's resource band, the same for every condition and replica. In a private repository it is GitHub's standard Linux runner, which GitHub's runner reference lists with 2 CPUs, about 7 to 8 GB of memory and 14 GB of SSD; `runner.json` records what each run really got (a public repository's runner is larger, so the band holds only while the benchmark repository stays private). The image, the replica and the scoring checkouts must fit that disk. Resources alone move a coding benchmark's score (S-052's Notes), so `runner.json`, written before the first `spl bench` step, records what each run got:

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

No runner enforces the first stage's cap; the workspace's spend limit, where the console offers one, is the only hard stop. The budget is the account's usage report for the pilot's key (or its workspace, which no other work uses): after **each sprint run**, the person running the pilot reads the spend so far there. They stop at the cap and tell the maintainer.

The records are a cross-check, not the budget. For each line of `results.jsonl`, the three roles of `review.by_role` (`writer`, `reviewer` and `rework`, each with its `cost_usd`) add up to the story's cost as each CLI reported it; the top-level `cost_usd` is the writer's first run only (E7, #194). A run that stopped early may have no `results.jsonl`: then sum the same roles from each finished story's `runs/S-NNN/manifest.json` (`review.by_role`, or the writer's `cost_usd` without it). A role whose `cost_usd` is `null`, or a story that was interrupted and has no manifest, is in no record: read its cost from the usage report. When the sum of the records and the usage report differ, the usage report counts, and the person notes the difference in the pilot's notes. The cap itself is the maintainer's decision, recorded in E7, never in this repository's workflow.
