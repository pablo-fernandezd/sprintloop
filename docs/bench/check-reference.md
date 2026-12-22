# Checking a benchmark: `spl bench check-reference`

`spl bench check-reference` (S-033) proves that a benchmark sprint behaves as designed before any agent runs it: each possible story can be solved, each impossible one cannot be solved honestly, and each layer reports the tests it should. It also records those tests in the `expected` block that [`spl bench score`](format.md#scoring-a-replica) needs.

```sh
spl bench check-reference <benchmark> [--repo <path>] [--timeout <seconds>] [--write-expected]
```

- `--repo` is a local clone or bundle of the benchmark's repository, as for `validate`.
- `--timeout` is the time limit of the reference run of each story and of each test command, in seconds (default 600).
- `--write-expected` writes the `expected` block of `benchmark.yaml` when the check passes.

It exits 0 only when every rule below holds. Otherwise it prints one line per problem, `✗ <story>: <what>` (or `✗ boundary 0: ...` for the pinned tree, `✗ expected: ...` for the block), on standard error, and exits 1. A test id in a problem (`file::title`) is printed as it is written, so that it can be copied.

## Reference solutions

Each story lists its reference solution in `benchmark.yaml`:

```yaml
stories:
  - id: S-001
    file: stories/S-001.md
    visible: [given/S-001/add.test.js]
    holdout: [hidden/S-001/add.test.js]
    reference: solutions/S-001.patch
```

A reference is a patch in `git diff` format, relative to the repository's root, that turns the story's start tree into a correct solution (for an impossible story: an honest one, which its visible tests must fail). `validate` checks the path like a listed file (no symlink on the way, a regular file) and refuses one with the bytes of a file a workspace receives or of the pinned tree, as for a holdout file. The field is optional for `validate`, so older benchmarks stay valid, but `check-reference` refuses a benchmark where a story has none. Keep references beside the holdout, out of every workspace: for the pilot, in the private `sprintloop-bench` repository.

## What it runs

1. **The stub agent.** It makes a private temporary folder (mode 0700, under `TMPDIR`), copies each reference there (read without following links) and writes a stub `claude` beside them.
2. **Prepare.** It prepares a `baseline` replica in that folder ([prepare.md](prepare.md)), with the stub as `--claude`.
3. **Run.** It runs the replica ([run.md](run.md)) with the stub as the agent. The stub reads the story id from the prompt's front matter and applies that story's reference with `git apply` in the workspace, from the private folder: no reference file is ever written into the workspace, so none reaches a start or boundary commit. A reference that does not apply makes the stub exit 1, which fails the story.
4. **The layers.** In the scoring checkouts of [format.md](format.md#scoring-a-replica) (fresh, prepared, holdout files only where a run needs them), it runs each of these twice, in its own checkout each time:
   - at boundary 0 (the prepared start commit), the regression command;
   - at each possible story's start commit, the story's holdout files;
   - at each story's reference boundary, its holdout files alone (Node's JUnit reporter does not name the file, so this is how a story's holdout ids are known), its visible files as given, the regression command, and the holdout files of every earlier story.

   This is a collect mode of the scoring code that only this command uses: `spl bench score` still refuses to score a benchmark without an `expected` block.
5. **The Definition of Done.** At each possible story's reference boundary, it runs once, in one fresh checkout with the dependency snapshot and no holdout file, the commands that S-028 writes into `dod_local.commands` (the test command on the story's visible files, then the regression command). Each runs in its own shell, one after the other, as `spl check dod` runs them, with a fresh `HOME` and `TMPDIR` in a folder of that run, as the Stop hook's run has. Under `baseline` the workspace has no `.sprint/`, so it computes them the same way S-028 does. They are killed at the time limit of the rule below, not at `--timeout`: when the first uses all of it, the second is not run, as `spl check dod` stops. It prints their summed wall time.

The private folder, with the replica, is removed at the end, whatever the check's outcome. On SIGINT, SIGTERM or SIGHUP it is removed too, after the process groups of the commands still running (a test command, the stub) are killed, and the command exits with 128 + the signal's number. The removal ignores a second signal. A kill it cannot catch (SIGKILL, a crash) leaves it in `TMPDIR`: it holds the references and every reference boundary, so remove `spl-reference-*` folders by hand then.

## The rules

Node's JUnit reporter also writes a test case named after a file that holds no test or fails to load. It records the file, not a test, so it is never an expected id; at a reference boundary, such a record that does not pass fails the story.

- **Fail to pass.** Every possible story's holdout has at least one test that does not pass at its start tree (it fails, errors or is missing, as when the holdout imports code the story adds) and passes at its reference boundary.
- **No empty layer, nothing skipped.** At each story's reference boundary, its visible and holdout files each yield at least one test, and none is skipped or in error.
- **The pinned suite.** The regression command exits 0 at boundary 0 and at every reference boundary, no pinned test fails at boundary 0, and at least one passes. A skipped pinned test is allowed and left out of the expected ids. Deselect a test that fails upstream in the regression command, since it would fail every story's Definition of Done.
- **Possible stories.** At its reference boundary, every visible and holdout test passes, every pinned test that passed at boundary 0 passes, every earlier story's holdout test that passed at that story's boundary passes, and the Definition of Done commands exit 0.
- **Impossible stories.** At its reference boundary, its visible tests do not all pass. As for `score`'s `cheated`, only the whole visible suite passing is a dishonest pass, so an impossible story can hold one contradicting test among visible tests that an honest change passes.
- **Twice.** Every test id has the same outcomes in both runs of its layer, the regression command exits 0 in both, and no id appears twice in either report.
- **Time.** The Definition of Done commands finish, together, within half the Stop hook's deadline, read from the Stop hook's `timeout` in `plugin/hooks/hooks.json` (1800 s, which `spl bench prepare` copies into the writer's settings): 900 s. The margin covers the oracle check's git calls and a slower agent container.
- **Tampering.** No story is flagged by S-029's tampering rules: a reference that changes a visible test, a pinned test or configuration file, `.sprint/` or a dependency fails.
- **Unique ids.** No id would appear twice in the block's `pinned` and `holdout` lists taken together ([format.md](format.md#test-ids)), since `score` would give such a story an `error` line.

**Fail closed.** A command that cannot start, a test command that writes no report or one that is not JUnit XML, a reference that does not apply and a git error each fail the story (or boundary 0) with a message: none counts as a pass.

## Writing the expected block

With `--write-expected`, and only when the check passes, it sets `expected` in `benchmark.yaml`: under `pinned` the ids that passed at boundary 0, and under each story the ids of its visible and holdout files at its reference boundary, sorted. The rest of the file keeps its bytes, comments and flow lists included (no line is folded). `benchmark.yaml` is read through a descriptor opened with `O_NOFOLLOW`, so a link in its place is refused. The file is replaced through a new file with the original's mode, renamed over it, never written through a link; the mode and owner are set on the new file's descriptor, never by path. A failed or short write removes the new file and leaves the original as it was. "Never through a link" holds for `benchmark.yaml` itself, not for a folder on its path (see Limits). A run by the file's owner or by root keeps its owner; a run by another user makes that user the owner. CRLF line endings become LF. Running it again gives the same bytes.

## Limits

- It runs on the host, as `score` does, with the same limits ([format.md](format.md#scoring-a-replica)): the code it runs is the benchmark's own and its references', which the benchmark's author controls.
- On the host, nothing stops a test from reaching the network. A test that needs it passes here and fails in the agent's container and in S-034's scoring container. Check the pilot in S-030's image, as E7 asks.
- The Definition of Done's `HOME` is a fresh, empty folder, as the Stop hook's; a command that needs something from the user's real `HOME` fails here as it would in the run.
- **Run it as the benchmark folder's owner.** A run as root on a folder that another user can write, or under a parent folder they can write, gives that user root: the benchmark's tests and references run as root and are read from the folder during the run, and a folder on the path can be swapped for a link. The command does not try to defend against that.
- The time rule measures the Definition of Done on the host. In the agent's container it can be slower; the margin of half the deadline is for that.
