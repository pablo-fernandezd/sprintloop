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
| `/sprintloop:start S-NNN` | Checks the Definition of Ready, then branches, writes the spec commit and stops for the oracle review; run again after it, implements |
| `/sprintloop:verify S-NNN` | Runs the local Definition of Done and moves the story to `verified` |
| `/sprintloop:pr S-NNN` | Opens the pull request from the repository's template, with evidence and cost |
| `/sprintloop:standup` | Read-only report of the sprint: stories, pull requests, blockers |
| `/sprintloop:retro <n>` | Writes proposed changes as files under `.sprint/proposals/`, never applies them |

`start` stops after the move to `specified`: a session that is neither the writer's nor one the
writer started reviews the acceptance tests before the code exists (ADR 14), and the review is
recorded with `spl ledger add-review --stage oracle`. The gate `oracle_review` of
`.sprint/workflow.yaml` refuses the move to `in_progress` without that record. A `workflow.yaml`
that `spl init` wrote before this gate existed does not have it: `start` stops all the same, and
the move then passes without a record, until you add the gate as the template has it.

`start` and `pr` run their first check before the model sees the prompt: if
`spl check dor` fails, or the repository has no `.github/pull_request_template.md`, Claude Code
stops the command and shows why. Where skill shell execution is disabled
(`disableSkillShellExecution`), their first step runs the same check through the model.
`retro` denies edits to `plugin/**` and `CLAUDE.md` (`Edit(...)` path rules, which cover Write)
and `standup` denies all writes, with `disallowed-tools`. Nothing else guards `CLAUDE.md` or
`plugin/`: the hooks (below) guard only the oracle and the workflow state, plus the Stop and
ledger checks, and Claude Code clears a skill's `disallowed-tools` when the user sends the next
message.

`start`, `pr` and `retro` start `spl`, `cat` and `date`, in that order, from the session's `PATH`
before the model sees the prompt. Nothing filters that `PATH`, so it must hold only absolute entries: a
relative or empty one names the working directory. The cost in a pull request comes from `.sprint/ledger.jsonl`
(S-014); with no ledger line for the story it is `unknown`.

## Agents

Each role gets only the tools it needs. Every agent's prompt has the same sections: Inputs,
Output (the exact report it returns) and Stop when.

| Agent | Job | Tools |
| --- | --- | --- |
| `sprintloop:refiner` | Brings one story to the Definition of Ready | Read, Grep, Glob, Bash, Edit, Write |
| `sprintloop:test-author` | Writes the failing acceptance tests and the spec commit | Read, Grep, Glob, Bash, Edit, Write |
| `sprintloop:implementer` | Makes the locked tests pass, in its own git worktree | Read, Grep, Glob, Bash, Edit, Write |
| `sprintloop:reviewer` | Clean-context review of a pull request, or of a story's acceptance tests before the code | Read, Grep, Glob, Bash |
| `sprintloop:explorer` | Answers one question with file references | Read, Grep, Glob, WebFetch, WebSearch |

The reviewer and the explorer cannot edit files or start subagents. The reviewer keeps Bash
to run the tests; outside the separate checkout described below it is read-only for shell writes
by instruction, and the hooks deny only the writes listed under Hooks. On Claude Code 2.1.331 the
reviewer actually gets only Read and Bash: the CLI drops Grep and Glob when Bash is present.

The reviewer runs a pull request's own code (install scripts, build, tests, any script or program
of the checkout) only in a separate checkout inside a container, a virtual machine or an
operating-system sandbox with no network but the model's API and none of your credentials
(tokens, `gh`'s login, git credential helpers, SSH keys, cloud keys). The one exception is that
API's key, when the agent itself runs inside. Without such a place it runs none of that code and
takes the checks' result from CI. This is an instruction to the agent, not a lock: Sprintloop
starts no container, so give the reviewer the place. Make the separate checkout a clone, and open
the session in your own checkout, not in that clone: the Stop hook then runs no command of the
clone, and a turn that ends there is blocked while a story is `in_progress` in it ("Whose
commands", below).

Claude Code's Bash sandbox counts as such a place only when all of this holds. The session is
opened in a checkout of the default branch, and the pull request is never checked out there: a
project's settings can change the sandbox, and its hooks and MCP servers run outside it. Under
`sandbox` in your user settings, `enabled`, `failIfUnavailable` and `network.strictAllowlist` are
`true`, `allowUnsandboxedCommands` is `false`, `excludedCommands` is empty, and `credentials`
denies every credential file and variable you have. `filesystem.denyWrite` names the session's
folder, so that no command changes what runs outside the sandbox, and `filesystem.allowWrite`
names the separate checkout. `network.allowedDomains` holds the package registry while the
dependencies are installed, and is empty before any of the pull request's code runs; your settings
have no allow rule for a `WebFetch` domain, since such a rule keeps that domain open. Prefer a
container or a virtual machine: the
[sandbox's documentation](https://code.claude.com/docs/en/sandbox-setup) (read on 2026-12-22)
says that it is not a security boundary.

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
| Stop | Runs `spl check dod` for each story `in_progress` in the project at the input's `cwd`, in `$CLAUDE_PROJECT_DIR`'s and in the one at the top of the `cwd`'s git checkout, where its commands may run ("Whose commands", below); once that passes, checks that the branch changed no other stories' locked files; while either fails, the stop is blocked and the agent gets the failures (at most 8 times in a row) |
| SessionEnd | Appends the session's story, duration and tokens to `.sprint/ledger.jsonl` of the project at the input's `cwd` (else `$CLAUDE_PROJECT_DIR`'s), with each subagent's role and tokens |

What each local check covers:

- **Which checkout.** The Stop hook judges the nearest project (a folder holding `.sprint/`) at or
  above the input's `cwd`, a git worktree or a second clone included, the one at or above
  `$CLAUDE_PROJECT_DIR`, and the one at the top of the `cwd`'s git checkout, once each. The top is
  the first folder at or above the `cwd` that holds a `.git` file or folder, passing over one that
  neither you nor root owns; when it holds no `.sprint/`, there is no third project. The message
  names the top project's folder when it is that one that fails. SessionEnd writes its ledger line
  to the `cwd`'s project first, with that project's story in progress. `spl check dod` and
  `spl move` judge the project they run in.
- **Which locked files.** `spl check dod` (and so `spl move` to `verified`) checks the story's
  own locked files against its spec commit. The Stop hook also blocks and names any file under
  `oracle.protected_paths` that is not the story's own (another story's locked test, a
  shared fixture) and that the branch changed since its merge base with the default branch, in a
  commit, the index or the work tree. A strengthen commit (ADR 8), a change that an approved
  exception on the default branch covers (ADR 10) and files merged in from the default branch
  pass. When the merge base is HEAD (a story worked on the default branch), the comparison starts
  at the merge base of the parents of the story's spec commits and no approved exception counts. Without a default
  branch (`origin/HEAD`, `origin/main` or `main`) the hook skips that check and says so.
- **Whose projects.** Every hook reads a project only when you or root own its folder and its
  `.sprint` (a link and where it leads). A project another user owns is skipped as if it held no
  `.sprint/`: none of its protected paths, stories, roles or commands apply, nothing from it is
  printed, and the hooks go on to the next project above it. Text the hooks print from a
  project's files (a protected path, a story id, a story file's path) has its control characters
  and line breaks escaped and is cut at 200 characters, marked with `…` (in its middle, in the Stop
  hook's line about a folder where it runs no command). A denied call names the project's folder and
  quotes at most three of its protected paths.
- **Whose commands.** Of the projects that it judges, the Stop hook runs the Definition of Done
  commands only of these:
  - a project at or above the folder where the session started: `$CLAUDE_PROJECT_DIR`, which Claude
    Code sets and which stays the same when the agent changes folder or enters a worktree (if it
    were not set, the folder where the hook runs would stand for it);
  - one in the same git checkout as that folder, or in another checkout of the same repository: its
    main checkout, when that one holds the git folder itself, or a git worktree that the repository
    itself lists. Below the top of such a checkout, only a project whose `.sprint/workflow.yaml` git
    tracks there: a dependency or an unpacked archive that lies in the checkout is not part of it;
  - one at or below a folder that you name in the variable `SPRINTLOOP_CHECKOUTS`, or in another
    checkout of the repository of a checkout that you name there.

  Of any other project, a second clone or a submodule included, it runs no command. While a story
  is `in_progress` there, or a story file there cannot be read, it runs nothing at all and blocks
  the stop, with one line that names the folder and the two ways out: the agent goes back to the
  folder where the session started before it ends the turn, or you name the checkout, if it is
  yours. With no story in progress there it says nothing. A named checkout still has to pass the
  ownership check below. A turn that ends at the start folder gets the Definition of Done of the
  project there, not of the one that the agent left. A session that starts above several
  repositories has no project there: such a turn ends with no Definition of Done, and no message
  says so.
- **Your other checkouts.** `SPRINTLOOP_CHECKOUTS` holds absolute folders, separated as in `PATH`; a
  relative or empty entry is ignored, `~` is not expanded, and a folder whose path holds a `:` can
  be named only through a link to it. Set it under `env` in your own Claude Code settings
  (`~/.claude/settings.json`), or, for a cloud session, in the variables of its environment. A
  session that starts in a folder above several repositories starts in none of them: name there the
  ones you work in. Everything below a named folder counts, so name your checkouts one by one, not a
  folder where you also put other people's. These layouts of your own need it too: a nested project
  whose `.sprint` is a link, since git tracks the link and not the file behind it; the main checkout
  of a repository made with `--separate-git-dir`, and that of a submodule, when the session started
  in one of its worktrees; and a checkout whose `.git` is a link, seen from another one. The `env`
  of the start folder's own `.claude/settings.json` can set it too, once you trust that folder in
  Claude Code: look there before you do. No list tells who wrote a branch: the hook runs what is
  checked out in your checkouts and their worktrees, so do not check out someone else's branch there
  to review it.
- **The launch project.** It is the root the launcher checked and ran the project's own `spl`
  from, which it passes as `SPRINTLOOP_PROJECT_ROOT`; that project alone is exempt from the
  ownership check. When `spl` comes from `PATH`, or `spl hook` runs without the launcher, the
  variable is unset and no project is exempt. A project (at the `cwd`, at the top of its checkout
  or at `$CLAUDE_PROJECT_DIR`) that, or whose `.sprint/` (a link and where it leads), belongs to
  another user than you or root is not used, and the hook does not say so. One that root owns
  while you are not root, or that all users can write, blocks the stop instead, unless it is the
  exempt launch project; when the one that blocks is at the `cwd`, SessionEnd writes to the launch
  project, if there is one. A project under another project's protected paths (a locked fixture)
  is never the `cwd`'s nearest project. The check does not protect a project folder that a shared
  group can write, one inside a folder others can write without the sticky bit or inside a folder
  another non-root user owns, or a `.sprint` link whose target sits in such a folder: those users
  can replace it.
- **What input.** Every hook reads its input to the end, in however many parts it comes, and judges
  it only then. It waits for that end until about 20 seconds after its process started, and reads at
  most about 512 MB. An input that is empty, is not a JSON object, cannot be read or has not ended by
  then denies the call (PreToolUse), blocks (PostToolUse and Stop) or leaves no ledger line
  (SessionEnd), and stderr says which of these it was. After a late input the check has less time.
  PreToolUse and PostToolUse look at the clock between the steps of their check: when they find that
  26 seconds have passed since the process started, they deny or block. A step that has begun goes
  on, so one long step, such as reading a project's stories, can still take the hook past the
  `timeout` of 30 seconds in `hooks.json`, which counts the launcher's time too. A call that
  PreToolUse does not check, such as Read or Agent, is allowed or routed at any time.
- **What holds.** The local checks read the checkout's own refs (where the default branch is)
  and do not see a new file that `.gitignore` ignores. CI's `spl check pr` checks
  every protected path of the pull request; the local checks give the early message.

The launcher looks for `spl` from the project root (the nearest folder above the session's
folder that holds `.sprint/`): `node_modules/.bin/spl` (add `sprintloop` as a
devDependency), then `dist/cli.js` in Sprintloop's own repository, then `spl` on `PATH`. It
checks the folders it walks through before it runs Sprintloop: every folder from the session's
folder up to the project root, and its `.sprint/` (for a link, the link's target). Each must be
owned by you or root, and not writable by others, nor by its group unless that is your private
group. The list below says what else must pass. At the first that fails, the walk stops, the project's own `spl` does not run, and
`spl` comes from `PATH` without `SPRINTLOOP_PROJECT_ROOT`. An `spl` from `PATH` still reads a
stopped project that you or root own, so that the oracle stays protected, but never treats it as
the launch project. `PATH` keeps only its absolute entries, so `node`, `spl` and the tools the
launcher uses never start from the working directory. The plugin's `hooks.json` starts the launcher
itself with `/bin/sh`, not with the `sh` that the session's `PATH` finds.

The launcher asks the same of what leads to the project and to its `spl`:

- **Above the project.** Every folder above the project root, up to `/`, and those that lead to the
  target of a `.sprint` link. Here a sticky folder that others can write, such as `/tmp`, passes
  when you or root own it. The session's folder, those up to the root and `.sprint/` get no such
  allowance.
- **Modules above the project.** A `node_modules/` in each folder above the project root, because
  Node looks there for a module that the project does not install. The sticky bit does not help it.
  Of a link there that leads to no folder now, only the owner is checked. So whoever makes a
  `/tmp/node_modules` of their own sends every project below `/tmp` to the `spl` of `PATH`.
- **The program.** `node_modules/`, `node_modules/.bin/`, the `spl` entry there, each folder from
  the project root down to the file it leads to, and that file. In Sprintloop itself: `dist/`,
  `dist/cli.js`, `package.json` and, if there is one, `node_modules/`. When the file is outside the
  project (`npm link`), the folders from `/` down to it count as folders above the project do, with
  their `node_modules/`, except that the file's own folder may not be sticky and writable by others.
- **Links.** On these ways the launcher follows each link one by one: a link passes when you or root
  own it, whatever its mode, and the folders it leads through are checked too.

A group is your private group when its name is your user name or its id is your user id, and
`getent group` and `getent passwd` list nobody else in it: no other member, and no other user
whose primary group it is. So a checkout made under a `umask` of 002, the default on many Linux
accounts, works as it is where each user has a private group. A group that these databases do not
list fully counts as shared: no entry for the group, a user list without you, a line without its numbers, `getent` reporting an
error, or `getent` or `id` missing or failing (macOS has no `getent`). The launcher sets no time
limit of its own on `getent`, only the hook's timeout: that denies a tool call, but on Stop it lets
the agent stop (S-014).

What the databases do not show, the launcher does not see: a member, a second entry of the group
or another user's primary group that a directory service leaves out; a group's password, or a
member that only `gshadow` names; and, in a container, the users and groups of the host, because
the databases are those of the system that the hook runs in. The match on your name or id makes
another member unlikely.

When the walk stops, the launcher writes one line to stderr before it runs the `spl` from `PATH`.
The line gives the folder, the reason, the `spl` that runs and, when the folder's group or others
can write it, the fix. For a folder above or outside the project, the target of a `.sprint` link
included, the fix is to take that permission away or to move the project. When `id`, `ls` or, for a link, `readlink` is missing or fails, the
reason is that the folder, file or link could not be checked. With no `spl` on `PATH`, the message that fails closed gives the same reason. The
messages name a path only when it holds plain characters (ASCII
letters, digits, spaces and `._/+@,:~=%-`). In a `claude -p`
session, Claude Code 2.1.331 neither prints the stderr of a hook that exits 0 nor sends it to the
model: for PreToolUse, PostToolUse and Stop it goes to the debug log (`--debug-file <path>`) and
to the session's transcript file, and for SessionEnd to neither. When `spl` exits 2, the line comes before the stderr of `spl`.

The walk starts from the folder's physical path, so a link is judged by its target's
folders. The launcher does not check the modules that `spl` loads from below `node_modules/`, the
files in `.sprint/`, such as `workflow.yaml` with the Definition of Done commands that the Stop hook
runs, or Node itself. Nor does it check the program that a shell file in `.bin/` starts (pnpm's layout; the
shell file itself is checked), or the `node_modules/` of a package that is inside the project but
outside the project's `node_modules/`. It checks once, before it starts `spl`: a `node_modules/` that appears later
in a sticky folder above the project is not seen. Keep the whole project
writable only by you: where its group is shared, run `chmod -R g-w,o-w <project>` once after a
checkout under a `umask` of 002. The check reads `ls -ldn` (and `ls -ldnL` for `.sprint/`): an
access control list that `ls` marks with `+` stops the walk, and one it does not mark is not seen, so it can let another user write a folder or
file that passes. On a link the mark does not count. On a folder above the project, or one that a
link out of the project leads through, it counts only when the folder's group can write it and it is
not sticky: on Linux, the group's permissions also limit what a POSIX access control list gives to
other users. The program's own folder and file, a `node_modules/` above the project, and the folder
outside that the project's own `node_modules/`, its `.bin/` or `dist/` links to are not among these:
there the mark always stops the walk, outside the project too. Where the mark does not stop it, a list of another kind
(macOS, NFSv4) is not read, so it can let another user write such a folder. The launcher fails closed when `spl`
is missing or crashes: tool calls are denied and the stop is blocked. Enable the plugin only in projects that use Sprintloop (`--scope project`).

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
ignored files named after the story. The restore and clean commands that the hook prints match
within one folder: for a name holding `*`, `?`, `[`, `\` or a byte that a command cannot show (a
control character's, or one that is not UTF-8), the operand is a `:(glob)` pathspec, where `*`
and `?` do not match `/`. In it `?` stands for one such byte or a `\`, so it also matches a file of
the same folder whose name differs only there, and where a tracked file has the
operand's own text as its name, git takes that file too, or instead (a folder of that name, it takes too). PreToolUse accepts that prefix on restore and clean operands that name locked files,
without `**` or a bare `*`, and denies any other pathspec magic (`:(top)`, `:/`, `:(exclude)`) in a
command that it reads as a restore or clean, a line of a here-document included. A quoted
glob that you or the agent write by hand without the prefix is judged by its text, while git also
matches `*`, `?` and `[!x]` across `/`: with any protected pattern whose wildcard is not a trailing
`/**` (`*.md`, `data/flat/*.json`), it can reset or delete unprotected files that match, a story
file included (a story reset away from `in_progress` silences both hooks). The default
`<folder>/**` stays inside the folder. The check looks for the repository only up to the first
folder that another user than you or root owns. Claude Code's sandbox
can add an operating-system lock on Bash; it is optional.

## Install

```
/plugin marketplace add pablo-fernandezd/sprintloop
/plugin install sprintloop@sprintloop --scope project
```

From a shell:

```
claude plugin marketplace add pablo-fernandezd/sprintloop
claude plugin install sprintloop@sprintloop --scope project
```

See the repository README for the `spl` command line tool and the method itself.
