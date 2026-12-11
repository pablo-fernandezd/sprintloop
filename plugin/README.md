# Sprintloop plugin for Claude Code

Sprintloop is a governed, measured agile loop for Claude Code agents: stories with
Given/When/Then acceptance criteria, a Definition of Ready, acceptance tests locked before
implementation, one writer per story, and a clean-context review before merge.

This plugin is the Claude Code side of Sprintloop: skills, agents and hooks.

## Skills

One command per ceremony. Each runs the `spl` command line tool, which must be on PATH (for now,
`npm ci && npm run build && npm link` in a clone of this repository). A skill that cannot find
`spl` on PATH stops.

| Command | What it does |
| --- | --- |
| `/sprintloop:refine S-NNN` | Brings a story to the Definition of Ready and moves it to `refined` |
| `/sprintloop:plan-sprint <n>` | Picks ready stories for the next sprint and writes its sprint file |
| `/sprintloop:start S-NNN` | Checks the Definition of Ready, then branches, writes the spec commit and implements |
| `/sprintloop:verify S-NNN` | Runs the local Definition of Done and moves the story to `verified` |
| `/sprintloop:pr S-NNN` | Opens the pull request from the repository's template, with evidence and cost |
| `/sprintloop:standup` | Read-only report of the sprint: stories, pull requests, blockers |
| `/sprintloop:retro <n>` | Writes proposed changes as files under `.sprint/proposals/`, never applies them |

`start` and `pr` run their first check before the model sees the prompt: if
`spl check dor` fails, or the repository has no `.github/pull_request_template.md`, Claude Code
stops the command and shows why. Where skill shell execution is disabled
(`disableSkillShellExecution`), their first step runs the same check through the model.
`retro` denies edits to `plugin/**` and `CLAUDE.md` (`Edit(...)` path rules, which cover Write)
and `standup` denies all writes, with `disallowed-tools`. Nothing else guards `CLAUDE.md` or
`plugin/`: the hooks (below) guard only the oracle and the workflow state, plus the Stop and
ledger checks, and Claude Code clears a skill's `disallowed-tools` when the user sends the next
message. The cost in a pull request comes from `.sprint/ledger.jsonl`
(S-014); with no ledger line for the story it is `unknown`.

## Agents

Each role gets only the tools it needs. Every agent's prompt has the same sections: Inputs,
Output (the exact report it returns) and Stop when.

| Agent | Job | Tools |
| --- | --- | --- |
| `sprintloop:refiner` | Brings one story to the Definition of Ready | Read, Grep, Glob, Bash, Edit, Write |
| `sprintloop:test-author` | Writes the failing acceptance tests and the spec commit | Read, Grep, Glob, Bash, Edit, Write |
| `sprintloop:implementer` | Makes the locked tests pass, in its own git worktree | Read, Grep, Glob, Bash, Edit, Write |
| `sprintloop:reviewer` | Clean-context review of a pull request | Read, Grep, Glob, Bash |
| `sprintloop:explorer` | Answers one question with file references | Read, Grep, Glob, WebFetch, WebSearch |

The reviewer and the explorer cannot edit files or start subagents. The reviewer keeps Bash
to run the tests, so it is read-only for shell writes by instruction; the hooks deny only the
writes listed under Hooks. On Claude Code 2.1.331 the reviewer actually gets only Read and Bash: the
CLI drops Grep and Glob when Bash is present.

Every agent inherits the session's model and effort. `roles` in `.sprint/workflow.yaml` can give
a role a tier (`light`, `standard`, `strong`) and an effort; the PreToolUse hook then applies them
when the session starts that role's agent, with the model that `SPRINTLOOP_MODEL_<TIER>` names in
your environment. See `docs/model-routing.md`. The ceremonies `plan-sprint`, `retro` and `standup`
read the sprint files themselves, with Read and Bash, and offer `sprintloop:explorer` as an
option for many files or a long ledger, without requiring it; their web tools are off while they
run, for the explorer too, which still searches the files with Grep and Glob. Session lines record real model names in `agents[].models`.

## Hooks

The hooks hold the rules without relying on prompts. Each one runs `spl hook <event>`
through `hooks/spl-hook.sh`.

| Event | What it does |
| --- | --- |
| PreToolUse (every tool) | While a story is `in_progress`, denies writes to the locked acceptance tests and fixtures, inside `.git`, to `.sprint/workflow.yaml`, creating a `.sprint/`, and hand edits of a story's `status`. Rewrites an Agent call to a plugin role with its tier's model and effort |
| PostToolUse and PostToolUseFailure (every tool) | While a story is `in_progress`, checks that no locked test or fixture differs from HEAD (changed, deleted, staged or new), whichever program wrote it; if one does, the agent gets the list and the `git restore` or `git clean` command for each |
| Stop | Runs `spl check dod` for each story `in_progress`; while it fails, the stop is blocked and the agent gets the failures (at most 8 times in a row) |
| SessionEnd | Appends the session's story, duration and tokens to `.sprint/ledger.jsonl`, with each subagent's role and tokens |

The launcher looks for `spl` from the project root (the nearest folder above the session's
folder that holds `.sprint/`): `node_modules/.bin/spl` (add `sprintloop` as a
devDependency), then `dist/cli.js` in Sprintloop's own repository, then `spl` on `PATH`. It
fails closed when `spl` is missing or crashes: tool calls are denied and the stop is blocked.
Enable the plugin only in projects that use Sprintloop (`--scope project`).

The hooks catch mistakes; they are not a sandbox. Any code they run can be changed with one
Write or Edit (`node_modules/sprintloop/dist/`, `dist/` in Sprintloop itself, the scripts the
Definition of Done runs, or this plugin's `hooks/` when it is loaded from a local folder), and
that switches them off. Install the plugin from the published marketplace, not from a local
folder. The ledger is self-reported: it reads files the agent can write. CI is the
enforcement: the pull request checks, including the `spl-gates` oracle gate (S-010). The
oracle hooks give the early, clear message: PreToolUse stops the calls that name a locked file,
and PostToolUse catches any other writer when the call ends, failed or not. It compares with
HEAD, so a commit or another move of HEAD, or a file a `.gitignore` ignores, is left to the Stop
hook and CI. While a story is in progress, the check needs git 2.41 or later (2.40 passes
the version check and then fails closed at `git status`; older git fails closed), reads the
files without the repository's filters, so files stored through one such as Git LFS are always
listed, and still applies a committed `.gitattributes` (`working-tree-encoding`, `ident`), as
`git add` and CI do. A story status
or `oracle.protected_paths` change by a script, in any call, silences both hooks, projects
below the session's folder are not checked after the call, and the Stop hook looks only at
ignored files named after the story. A quoted glob in a restore or clean
command is judged by its text, while git also matches `*`, `?` and `[!x]` across `/`: with any
protected pattern whose wildcard is not a trailing `/**` (`*.md`, `data/flat/*.json`), and in the
hook's own printed command for a name holding `*`, `?`, `[`, `\` or a control character, it can
reset or delete unprotected files that match, a story file included (a story reset away from
`in_progress` silences both hooks). The default `<folder>/**` stays inside the folder;
`:(glob)` pathspecs are the planned fix. Claude Code's sandbox
can add an operating-system lock on Bash; it is optional.

## Install

```
/plugin marketplace add pablo-fernandezd/sprintloop
/plugin install sprintloop@sprintloop
```

From a shell:

```
claude plugin marketplace add pablo-fernandezd/sprintloop
claude plugin install sprintloop@sprintloop --scope project
```

See the repository README for the `spl` command line tool and the method itself.
