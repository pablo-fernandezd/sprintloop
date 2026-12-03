---
name: pr
description: Open the pull request for one verified Sprintloop story, with a body that follows the repository's pull request template and gives the story id, the evidence and the cost.
argument-hint: S-NNN
allowed-tools: Bash(cat .github/pull_request_template.md)
disable-model-invocation: true
---

Open the pull request for story $0. This is the repository's pull request template. Claude Code stops this command if the file is missing, unless skill shell execution is disabled, in which case the line below is a placeholder and step 1 applies:

!`cat .github/pull_request_template.md`

## Steps

1. If the template is not shown above (shell execution disabled), read `.github/pull_request_template.md` yourself. If the file is missing, stop.
2. Check that `.sprint/stories/$0.md` is `verified` and that you are on its branch. If not, stop.
3. Run `spl check dod $0` and keep the command and its output: that is the evidence.
4. Write the body to a file, keeping every heading of the template above, in its order, and filling each one:
   - The story section starts with `Story: $0` and the story's risk.
   - `Acceptance evidence`: one row per acceptance criterion of the story, with the test that checks it and its result, then the commands you ran (`spl check dod $0` included) and their output.
   - The gates checklist: tick only what you ran and saw pass.
   - `## Cost`: read `.sprint/ledger.jsonl` and add up the lines whose `story` is `$0` (tokens, duration). If no line names it, or the file is missing, write `unknown`. Never estimate or invent a number.
   - Any other section of the template: fill it, or write "n/a" with a reason.
5. Push the story branch, then open the pull request from it with `gh pr create --body-file <file>` (or the GitHub API if `gh pr` is not available). Add `Closes #<n>` only if the story file or the user names the issue; never guess the number.
6. Run `spl move $0 in_review --confirm pr_opened`, commit it and push.

`spl` is the Sprintloop CLI and must be on PATH; if it is not, stop and say so.

## Stop when

- The template is missing: stop. Do not write a body without it.
- `spl check dod $0` fails: show its output and do not open the pull request.
- The pull request is open and the story is `in_review`.

## Output

```
Story: $0
PR: <url>
Evidence: spl check dod $0 -> <pass | fail>
Cost: <tokens and duration from .sprint/ledger.jsonl | unknown>
Status: in_review | stopped
```
