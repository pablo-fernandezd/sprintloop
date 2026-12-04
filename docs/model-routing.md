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

A role with no entry, a tier that is `inherit` or whose variable is unset, and an effort that is
`inherit` leave that field as the session gave it.

## What happens

When the session starts a role's agent with the Agent tool (`sprintloop:<role>`, or `<role>`
alone), the plugin's PreToolUse hook answers with the call's input plus `model` and `effort`.
It grants no permission and changes nothing else. A variable that is not a plain model
identifier, or a `roles` section that does not validate, makes the hook deny the call (fail
closed). Calls to other agents and other tools are untouched. The main session's model stays
the user's choice.

The ceremonies `plan-sprint`, `retro` and `standup` gather their context through
`sprintloop:explorer`, so the explorer's tier decides what their searches cost. Their
`disallowed-tools` deny the search and web tools to the main session while they run; Claude Code
applies those rules to the subagents too, so the explorer searches the repository with Grep and
Glob and has no web tools there.

## Measure

The SessionEnd hook adds an `agents` list to the session's ledger line: for each subagent, its
role, tier and effort (as `roles` mapped them), and its tokens split by the model each message
names. These tokens are part of the session's, not added to them. `spl report <sprint>` shows them
in a table "Tokens by role, tier and model". Cloud sessions that do not run the plugin record
no agents.

## Changing a default

Moving a role off `inherit` is a decision for a retrospective, with evidence from the evaluation
harness (E7) that the role's gate results do not get worse: DoD failures, review blockers and
rework on the same tasks. The explorer is the first candidate.
