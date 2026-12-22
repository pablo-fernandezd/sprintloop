# Secure-coding rules

ADR 12 (level 1 and the secure-coding list). Writers follow these rules; reviewers check them, and the security review of every `medium` and `high` story checks them first. Each rule comes from a finding in this repository's own reviews, named by its pull request, so that the rule keeps its reason.

CI checks a part of them on every pull request, in the `spl-security` job (S-043): a dependency audit (`npm audit` with [`audit-allowlist.yaml`](audit-allowlist.yaml)), a secret scan of the diff, the list of runtime dependency changes, and CodeQL. Passing those checks does not mean the rules hold: most of them are only checked by a reader.

## 1. Fail closed

Every input the code cannot read, parse or trust fails the check, the gate or the command, with a message. A missing file, a git error, a command that cannot start, an unexpected answer, a timeout and a budget that runs out all fail; none of them passes silently or falls back to a default that passes.

A command loads the code that does its work only when it runs (S-089), so only then does a missing file of that code show. Import the code before the command prints or changes anything, and outside the command's own `try`, so that the error is reported like any other that no command handles (rule 2). In a hook that can block a call or a stop, import it inside the `try` that makes the hook exit with 2.

- S-008 (#37): a recursion cap and a deadline in the oracle guard let a call through when they ran out.
- S-010's security review (fixed in #63): a gate counted a file git called binary as one line, so 1,501 lines of code passed a 600-line limit.
- S-024 (#114): a cancelled job made the judge skip, and a skipped job counts as a success; `spl-verdict` now fails unless the judge ran and passed.

## 2. No shell strings built from input

Run programs with an argument list (`spawnSync(cmd, args)`), never a command string that holds a name, a path, a title or any other text from an input. In a workflow, pass event text (`github.event.*`, `github.head_ref`) through `env:` and quote it; never write `${{ ... }}` into a `run:` script. Start programs by absolute path, or from absolute `PATH` entries only: a relative or empty entry runs whatever the tree holds under that name. Escape any untrusted text printed to CI logs or job summaries (file names, package names, a parser's own warnings, which quote the input): the runner acts on a `::` workflow command at the start of a line (after any whitespace) and on the legacy `##[` form anywhere in a line, so break both everywhere. Replace or escape the characters that reorder, split or hide text too: control and format characters (`\p{Cc}`, `\p{Cf}`) and the separators U+2028 and U+2029. A command prints its messages one line at a time, with `say` on standard output and `warn` on standard error (`src/security/common.ts`), never with `console.log` or `console.error` alone. Both pass the line through `printable`:

- `printable` (`src/security/common.ts`) shows each such character as `?`, except U+200C and U+200D between two letters, which some scripts need, and breaks `::` and `##[` with U+2060. A line break in the text is such a character too, so a list is printed with one call for each of its items. In a gate's details, such as the output of a command that failed, a tab is a space.
- `oneLine` (`src/cli/check.ts`) is the rule of the gates of `spl check pr` and `spl check tests` instead: it escapes each such character as `\uXXXX` and breaks `##[`. It keeps `::` as written, so that a name reads as it is: the runner reads `::` only at a line's start, and there each line has the gate's own mark or a quoted name, with every line break in the text escaped.

These outputs do not go through `say` and `warn`, or not in the same way:

- `spl bench check-reference` prints with `warnWithIds`: the test ids (`file::title`) that it knows stay as they are, so that a person can copy them. Each line starts with the command's own mark.
- `spl hook post-tool-use` prints with `console.error` (`src/cli/commands/hook.ts`) the message that `src/hooks/protect-oracle/state.ts` makes. The names of the locked files that changed, in the list and in the commands that restore them, keep `::` and `##[`: with U+2060 in it, a command would name another file. The hook escapes every control and format character in these names. The other text that it quotes goes through `printable`.
- `spl hook pre-tool-use` writes its answer as text and as JSON. The text that it quotes goes through `printable`.
- `spl sync` only shows those characters as `?`. It keeps `::`, `##[` and line feeds as they are (S-069 AC4).
- The errors about the command line itself, such as an unknown option, are commander's: they quote what was typed as it was typed.
- What the programs that `spl bench` starts print, such as a benchmark's setup, passes through as it is.

An error that no command handles goes through `warn` too: `src/cli.ts` prints it as one line, `✗ spl <command>: <message>`, with no stack trace, and exits with 1 (S-088). A command that expects an error still handles it, with its own text. An error that leaves the action of `spl hook pre-tool-use`, `post-tool-use` or `stop`, such as that of a file that is missing, blocks instead: `src/cli/commands/hook.ts` prints one line, `Sprintloop <event> hook failed closed: <message>`, and the exit status is 2 (S-089). `pre-tool-use` lets a call through only when its code ran to its end. The yaml library prints its warnings itself, so give `parse` the option `{ logLevel: "error" }`.

What a command writes as data is not a message, and has the rules of its format: the ledger, a run's records, and the tables of `spl report` and `spl bench summary`.

Where this rule comes from:

- S-010 (#50): the judge was built so that no event text reaches a shell command, and its locked tests forbid it; S-010's security review (issue #56) still listed workflow-command injection through names printed raw, and S-021 (#63) escaped them.
- S-014 (#52): a folder named `-` was read as a Node option.
- S-043 (#149): the yaml library's warnings quoted the head's allowlist raw on stderr, and a file name holding `##[` could forge an annotation.
- S-069 (#265): names with format characters or `##[` were printed as given by some commands; the gates, `spl security` and `spl ledger` followed this rule from then on.
- S-088 (#320): the other commands and the hooks printed with rules of their own, and an unexpected error ended in a stack trace; now the commands print with `say` and `warn`, and the hooks follow the same rule, but for the outputs above.
- S-030 (#130): `docker` was started by bare name from the agent's workspace, so a relative `PATH` entry ran the agent's own `./docker` on the host.

## 3. Isolated git configuration

Git run on a tree someone else wrote reads that tree's configuration, attributes, hooks and templates. Run it with `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=/dev/null` (and `GIT_ATTR_NOSYSTEM=1` where attributes matter), with `--no-textconv --no-ext-diff` on every diff, `--text` where binary detection would hide content, and `--template=` on clone and init. Never run hooks or filters of a repository that an agent or a pull request wrote.

- S-021 (#63): the pull request's own `.gitattributes` (`working-tree-encoding`, `filter=lfs`) shrank the line count of the size gate.
- E7 refinement (#82): hooks, filters and `gpg.program` planted in the agent's `.git` would run at the next commit.
- S-027 (#108): `/etc/gitattributes` and the system template folder changed the root commit.

## 4. Refuse symlinks and hard links where a path is trusted

Where code reads or writes a path inside a tree that someone else controls, refuse a symlink at every level of the path, a hard link (`nlink > 1`) and any special file (FIFO, socket, device). Open with `O_NOFOLLOW`, check with `fstat` on the descriptor, and change modes and owners through the descriptor (`fchmod`, `fchown`), never through the path after the check. Create temporary files with a random name and `O_EXCL`.

- S-010's security review (fixed in #63): a locked test could be a symlink whose target is edited later, and the gate saw no change.
- S-015 (#57): the sync wrote through a planted `<story>.md.spl-sync` symlink, overwriting a locked test and a file outside the repository.
- S-029 (#109): a ledger replaced by a symlink to old bytes read as an append.
- S-033 (#144): a root `chown` followed a symlink the agent planted.

## 5. Least privilege in workflows, actions pinned by commit SHA

A workflow job gets `permissions: contents: read` unless it needs more, and says why next to the permission. Jobs that judge a pull request run on `pull_request`, never `pull_request_target`, use no secrets, check out with `persist-credentials: false`, and run no code of the head: `spl` and any action they trust come from the base. Every action is pinned by a full commit SHA with its version in a comment, and every package or image version is checked against its source in the session that pins it.

A review follows the same rule. A person or an agent who reviews a pull request runs its code (install scripts, build, tests, any script or program of the checkout) only in a separate checkout inside a container, a virtual machine or an operating-system sandbox that has no network but the model's API an agent needs, and none of the reviewer's credentials (tokens, `gh`'s login, git credential helpers, SSH keys, cloud keys). The one exception is that API's key, when the agent itself runs inside. Without such a place, the reviewer runs none of that code and takes the checks' result from CI.

- S-024 (#114): an old `actions/download-artifact` pin had a zip-slip bug that let the head's artifact overwrite the trusted action.
- S-030 (#130): a pinned Debian package version that does not exist, cited from a site nobody could read.
- S-043: the `check` job's `actions/checkout` and `actions/setup-node` were pinned by tag; they are pinned by SHA now, and a test checks every workflow.
- S-046 (#179): CI runs the head's locked tests with no network and no credentials, so that judging a pull request asks no trust of its code; a review needs the same.

## 6. No secrets in logs, fixtures or transcripts

Never print a token, a key or a credential, whole or in part: name the file, the line and the kind instead, as the secret scan does. Mask tokens in error messages, in every form they can take (trimmed, URL-encoded, in a remote URL). A test that needs a credential-shaped string assembles it at run time. Fixtures, transcripts and recorded output are minimised before they are committed: no system prompt, no environment, no real model identifier, no real credential.

- S-014 (#52, #76): a recorded transcript fixture held the harness's whole system prompt and a model identifier, and needed an approved oracle exception to redact.
- S-015 (#57): the sync's token masking missed trimmed, split and URL-encoded forms.
- S-017 (#75): two run fixtures needed redaction after the spec commit.
