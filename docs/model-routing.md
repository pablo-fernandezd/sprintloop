# Model and effort per role

Sprintloop can run each plugin role on a model and reasoning effort that fit its work, and
measures what each role spends (S-025). By default nothing changes: every role inherits the
session's model and effort.

## Configure

Two mappings, kept apart on purpose:

1. **Role to tier and effort**, committed, in `.sprint/workflow.yaml`:

   ```yaml
   roles:
     explorer:    { tier: light, effort: low }
     reviewer:    { tier: inherit, effort: inherit }
   ```

   Roles: `refiner`, `test-author`, `implementer`, `reviewer`, `explorer`. Tiers: `light`,
   `standard`, `strong` or `inherit`. Efforts: `low`, `medium`, `high`, `xhigh`, `max` or
   `inherit`. `spl validate` rejects anything else, including a `model` key.

2. **Tier to model**, never committed: the environment variable `SPRINTLOOP_MODEL_<TIER>`
   (`SPRINTLOOP_MODEL_LIGHT`, `SPRINTLOOP_MODEL_STANDARD`, `SPRINTLOOP_MODEL_STRONG`). Set it in
   your shell, or in the `env` of your Claude Code user settings (`~/.claude/settings.json`). Do
   not set it in a project's committed `.claude/settings.json`. The value must be one of the
   model aliases that your Claude Code version's Agent tool accepts for `model`; Claude Code
   denies the call otherwise.

A role with no entry, a tier that is `inherit` or whose variable is unset or empty, and an effort
that is `inherit` leave that field as the session gave it. The value is taken as it is: a variable
that holds only white space, or white space before or after the name, is not a plain model
identifier, and the hook denies the call.

## What happens

When the session starts a role's agent with the Agent tool (`sprintloop:<role>`, or `<role>`
alone), the plugin's PreToolUse hook answers with the call's input plus `model` and `effort`.
It grants no permission and changes nothing else. A variable that is not a plain model
identifier, or a `roles` section that does not validate, makes the hook deny the call (fail
closed). Calls to other agents and other tools are untouched. The main session's model stays
the user's choice.

The ceremonies `plan-sprint`, `retro` and `standup` read the sprint files in the main session,
with Read and Bash (it has no Grep or Glob tool), and offer `sprintloop:explorer` as an option,
not a requirement: it helps when there are many files or a long ledger, and when it runs, the
explorer's tier decides what its searches cost (S-055). Their
`disallowed-tools` deny WebSearch and WebFetch to the main session while they run. Claude Code
applies those deny rules to the subagents too, so during a ceremony the explorer has no web tools,
and it searches the repository with Grep and Glob. The skills leave Grep and Glob allowed on
purpose: a deny rule for them would also deny the explorer's calls (review round 1 of #112).

## Measure

The SessionEnd hook adds an `agents` list to the session's ledger line: for each subagent, its
role, tier and effort (as `roles` mapped them), and its tokens split by the model each message
names. These tokens are part of the session's, not added to them. `spl report <sprint>` shows them
in a table "Tokens by role, tier and model". Cloud sessions that do not run the plugin record
no agents. The session counts a message that appears in two transcripts once, while each agent
counts it in its own, so the agents' sum can exceed the session's tokens in that case.

The hook caps what a subagent can put on the line: at most 1000 agents (later ones are left out),
at most 50 models per agent (the rest is counted under `unknown`), an agent whose id is over 200
characters is left out, and an agent type or a model name over 200 characters is recorded as
`null` or `unknown`. It reads only subagent files that are regular files with a single link,
opened without following a symlink, and only from a session folder that is not a symlink. A
session line whose agents do not match the schema is written without them.

The hook reads each transcript up to the size it had when the hook checked it, so what is written
to the file after that is left out of the line. On Linux it also compares the real path of each
subagent file it opened (`/proc/self/fd`) with the path it listed in the session's `subagents/`
folder, and leaves the file out when they differ, for example because a folder was replaced by a
link in between. With no `/proc` on Linux, no subagent file is counted. On other systems there is
no such comparison: a folder replaced by a link after the hook listed it can lead the hook to
files outside `subagents/`, and they are counted.

The line goes to the project's own `.sprint/` folder. When `.sprint` or `.sprint/ledger.jsonl` is a
link, nothing is written:

- `spl ledger add-run` and `spl ledger add-session` say why and exit 1.
- `spl check dod` prints a warning and keeps its verdict. When `.sprint` is a link to nothing, or a
  loop of links, it cannot run and exits 1.
- `spl move` does the same when `.sprint/ledger.jsonl` is the link. When `.sprint` is the link, it
  refuses the move before any gate runs.
- The SessionEnd hook says why and exits 1. When `.sprint` is a link to nothing, or a loop of links,
  the hook finds no project there and exits 0.

**Real model names reach the ledger.** `agents[].models` is keyed by the model that each message
names, which is the real model id, and the ledger is committed in many projects. A project that
must not commit model names can keep `.sprint/ledger.jsonl` out of git (add it to `.gitignore`)
or remove the `models` keys before it commits a session line. In Sprintloop's own repository,
a test fails `npm run check` (and so the Definition of Done and CI) when a tracked file names
one of the pinned CLI's model aliases, so a session line with a real model id in the tracked
ledger is caught locally before it is committed; nothing stops a plain `git commit` that skips
the check (follow-up #167).

## Changing a default

Moving a role off `inherit` is a decision for a retrospective, with evidence from the evaluation
harness (E7) that the role's gate results do not get worse: DoD failures, review blockers and
rework on the same tasks. The explorer is the first candidate.
