# Sprintloop plugin for Claude Code

Sprintloop is a governed, measured agile loop for Claude Code agents: stories with
Given/When/Then acceptance criteria, a Definition of Ready, acceptance tests locked before
implementation, one writer per story, and a clean-context review before merge.

This plugin is the Claude Code side of Sprintloop. Hooks arrive in a later story (S-014).

## Skills

One command per ceremony. Each runs the `spl` command line tool. The `` !`spl ...` `` lines that
`start` runs before the model need `spl` on PATH (for now, `npm ci && npm run build && npm link`
in a clone of this repository). S-014's hook launcher will resolve it from `node_modules/.bin`
or `node dist/cli.js` as well. A skill that cannot find `spl` stops.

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
`retro` and `standup` deny writes to `plugin/**` and `CLAUDE.md`, or all writes, with
`disallowed-tools`; the hooks (S-014) remain the enforcement boundary. The cost in a pull request comes from `.sprint/ledger.jsonl`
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
to run the tests, so it is read-only for shell writes by instruction; the Sprintloop hooks are
the enforcement boundary. On Claude Code 2.1.331 the reviewer actually gets only Read and Bash: the
CLI drops Grep and Glob when Bash is present.

## Install

```
/plugin marketplace add pablo-fernandezd/sprintloop
/plugin install sprintloop@sprintloop
```

From a shell:

```
claude plugin marketplace add pablo-fernandezd/sprintloop
claude plugin install sprintloop@sprintloop
```

See the repository README for the `spl` command line tool and the method itself.
