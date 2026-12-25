# `.sprint/`

This directory is the source of truth for **what** is built and **why**. GitHub Issues and milestones mirror it for visibility.

| Path | Contents |
| --- | --- |
| `workflow.yaml` | States, allowed transitions, gates, protected oracle paths, limits and risk tiers |
| `epics/E*.md` | One file per epic: goal and story list |
| `stories/S-*.md` | One file per story: front matter (id, epic, status, risk, sprint, dependencies, scope, and the human checks below), the story and Given/When/Then acceptance criteria |
| `exceptions/X-*.md` | One file per exception to a rule that the maintainer approved (ADR 0010), in a form that `spl` reads |
| `sprints/sprint-NN.md` | Sprint goal, stories, capacity, review and retrospective |
| `ROADMAP.md` | Releases and their sprints |

## Rules

- One story, one branch (`s-NNN-short-name`), one pull request.
- A story is only worked on once it passes the Definition of Ready (`gates.dor` in `workflow.yaml`).
- Acceptance tests for a story are committed before its implementation and are locked while it is `in_progress`.
- They are reviewed before the implementation, by a reviewer that the writer did not start (the oracle review, ADR 0014). `spl move <story> in_progress` refuses a `specified` story until `ledger.jsonl` holds that review for the story's spec commit. In this repository the writer pushes the branch and stops at `specified`. The orchestrator starts the reviewer, commits its `-strict` files, records the review with `spl ledger add-review --stage oracle` and pushes. Then the writer pulls and goes on.
- Stories for a sprint are refined during the previous sprint; later epics stay at epic level.

## Human checks

A story says what a person must check by hand, because tests cannot judge it (ADR 0011). Three optional fields of its front matter hold this:

```yaml
human_checks:                # each one a sentence that a person can tick
  - "The error message names the missing file"
evidence: optional           # none | optional | required; required needs at least one check
touches: [usage]             # what the story changes: usage | security | legal | release
```

- `spl validate` refuses an empty check, a check given twice, an unknown value, and `evidence: required` with no check.
- `human_checks.required_for` in `workflow.yaml` lists the risks and the kinds of change that need at least one check. `spl check dor` and `spl move <story> refined` refuse such a story while it has none, and name the risk or the kind. Both lists must be there (`[]` asks for nothing). A workflow with no `human_checks` key has no such rule.
- The kinds are ADR 0011's: `usage` is how a user starts or uses the product in a way tests cannot judge, `security` a security boundary, `legal` personal data, licensing or anything legal, and `release` a release or anything that reaches production. [`docs/limitations.md`](../docs/limitations.md) says what a person checks for each; it calls the first kind `use`.

### In the pull request

`spl check pr` holds a pull request whose story has human checks until a person has validated it (ADR 0011 point 3, S-042).

- **The writer** (the `/sprintloop:pr` skill) writes one unticked box per check in the `## Human validation` section of the body, in the story's words, and sets the label `needs-human-validation`. That label only shows people that the pull request waits for one: the gate does not read it. The writer never ticks one of these boxes, never adds the `Validated in:` link and never sets `human-validated`.
- **The person** does the checks. Then, in one edit of the body, they tick each box, put an `https://` link (to a page, a file or an image) on a line under each box when the story's `evidence` is `required`, and add after `Validated in:` the link to their own message that says the checks passed. Evidence holds no secret and no personal data. They set the label `human-validated` last. In this repository each edit and each label change starts CI again and cancels the run before it. When a later push or an edit of the body changes what they checked, they remove the label and check again: CI does not do it. When all is there, the gate prints the words of each check that the label vouches for.
- **The `human` gate** reads the checks and `evidence` of every story that the title or a `Story:` line of the body names, at the base branch's current commit (as the rules below), so a pull request cannot change its own checks. A story file there that is not a regular file, does not parse, or has a `human_checks` or `evidence` that `spl validate` refuses fails the gate until it is right on the base branch.
- The body has exactly one `## Human validation` section, which ends at the next heading of level 1 or 2. A box is a line that starts with `- [ ]`, `- [x]` or `- [X]`, after at most three spaces, and the rest of the line is its words. Each check has a box there with its words as the story has them (a run of white space counts as one space), and every box with those words is ticked. An open box in a list of another form (`* [ ]`, `1. [ ]`) counts as open too. Two stories with the same check share its box. A link counts as evidence when it stands under the box, before the next box and before the `Validated in:` line; one on a line that starts with `[name]:` does not count, because Markdown reads such a line as the definition of a link and shows nothing for it: write `[name](https://…)`. What is in an HTML comment or a fenced code block does not count, and one that is never closed runs to the end of the body. A Markdown parser says what is a code block, a heading, HTML or text, so a code block in a list item or a quote ends with it at the latest. The gate finds comments by rules of its own, also in a code span, and no such rules match every page. So what makes the gate green (a ticked box, a link, the section's title) counts only where no comment can hide it, and what makes it red (an open box with a check's words, a second title) counts unless it is sure to be hidden: in a code block, or in a comment whose `<!--` starts a line and that has no `--!>`, where a browser ends it. When a line that names a `<!--` hides a box or a link from the gate, move it below the section or reword it. A check that names a comment has it in backticks, or the page does not show it. Its box has the same words, outside of HTML, with no other comment and no `-->` beside or under them.
- The gate prints no line when no story that the pull request names has a human check on the base branch. A story that the base branch does not hold yet has none there. With the label `no-story` and no story on a `Story:` line it judges nothing, and a notice names the title's stories that have human checks. The gate does not know which stories are done, so a later pull request that names a merged story with checks is asked for them again. A merge record or a small fix, with nothing new for a person to check, takes the label `no-story` and names the story in its title only, with no `Story:` line. [`docs/limitations.md`](../docs/limitations.md#it-cannot-see-a-screen-or-use-a-device) says what the gate cannot see.
- **The merge record** adds what the person did to the ledger: `spl ledger add-human-check --story S-NNN --checks <n>`, with `--minutes <n>` and `--findings <n>` (problems found) when they are known. `spl report` adds the lines up per story.
- **A project that adopts this** adds the section to its own pull request template, creates both labels (`gh label create needs-human-validation`, `gh label create human-validated`), and runs `spl check pr` again when a label or the body changes (the `types` of `pull_request` in this repository's `ci.yml`).

## Approved exceptions

A rule can be wrong for a particular case (ADR 0010). Only a human maintainer approves an exception, and it covers that case alone. Where a gate must honour it, it is recorded in `exceptions/X-NNN.md`:

```markdown
---
id: X-001
story: S-014
rule: oracle_lock            # or status_transition
case:                        # oracle_lock: the commit (full SHA) and the files it may change
  commit: 5aa8c1dd3ae294ab78a89e680288f46bdf865ded
  files:
    - tests/acceptance/S-014.hooks.test.ts
# case: { from: in_progress, to: merged }   # status_transition: the exact move
approved_by: Pablo
approved_on: 2026-12-03
approved_in: https://github.com/pablo-fernandezd/sprintloop/pull/52
---

Why the rule does not fit here, and which guarantees still hold.
```

- `spl validate` checks the schema: the rule is one of `oracle_lock` and `status_transition`, the commit is a full SHA, files are listed once each, `from` and `to` are different states of `workflow.yaml`, the date is `YYYY-MM-DD`, the link is `https://`, and the story exists.
- `spl check dod` (and the Stop hook) and `spl move` read records only when they would fail otherwise, and only from the tree of the merge base of `HEAD` and the default branch (`origin/HEAD`'s target when it is under `refs/remotes/origin/`, else `origin/main`, else `main`; a local `main` is used only when there is no `origin/main` at all: one that git cannot read, such as a symbolic ref to a missing ref, fails the lookup). A record counts only when the default branch's tip holds the same blob as the merge base, so a record that the default branch removes or changes is revoked, and stops counting on a branch that forked before until it merges `main`. An `oracle_lock` record passes exactly its commit's changes to its files, which then become the baseline of those files. A `status_transition` record lets `spl move` make exactly that move for that story. Both name each record they use.
- A record that the story's branch, index or work tree adds or changes is ignored, with a note: a record takes effect only once it reached the default branch through a reviewed pull request, opened after the maintainer's decision (S-023's own pull request added the first five). So an agent cannot approve its own exception. Records that cannot be read (no default branch, no merge base, a shallow clone, a git error, a record that does not parse) fail the gate.
- `spl report` counts the records in the work tree per story in its own table, next to the gate failures and never mixed into them.
- `spl check pr` fails a pull request that adds, changes, deletes or renames a file at or under `exceptions/` until it has the label `exception-approved`, and lists each path either way (S-068). It lists the files that a merge changes there (next item). It reads the label from the event and does not check who set it (#58 item 2), so a maintainer sets it after deciding the case.
- `spl check pr` judges what the merge of the pull request changes on the base branch's current commit (S-087). It judges git's default merge and, for each merge base, the merge from that base alone in which git looks for no renames (S-090). The size gate prints the largest count of lines among the results. The `trusted` and `exceptions` gates and the `workflow` notice list each path that they list for one of the results. A file that the base branch renamed since has its new name there. The oracle gate judges the branch's commits and also lists each locked file that one of the merges changes, unless a story's spec commit or a valid strengthen commit accounts for it. The `workflow` notice also names what the install refuses in the lockfile and `package.json` of HEAD, which CI installs. When git makes none of the merges without a conflict, every gate judges as it did before S-087, and a line `merge` says why. When git fails at one of them for another reason, the gates judge the results that there are, and the line says which merge was not made. That line fails nothing. Merging the base branch into the branch leaves one merge to judge, and the next run judges its result.
- GitHub makes the merge that lands (S-090). Checked on 2026-12-22: its merge commits are made without looking for renames, and from one merge base where there are two. Not checked: three or more merge bases, attributes, and what a squash or a rebase merge makes. A git before 2.50 still follows a renamed file in the merges from each merge base, and leaves out renamed folders only; the CI runner's git is newer.
- `spl check pr` judges a pull request by the rules of the merge base, the event's `base.sha`, the base branch's current commit and HEAD together: every path that one of them protects, and the smallest `limits.max_pr_changed_lines` (S-068). A story locked on the base branch after the pull request branched is locked for it too: a file that it adds to that story needs `oracle-change-approved`, or the branch merges the base branch first.
- The base branch's current commit is the one that `refs/remotes/origin/<base.ref>` names in the clone, as the job's full checkout fetched it; in a clone without that ref, `base.sha` stands for it. It is the current commit at the time of the run: a run that ended before the base branch moved is not judged again, so whoever merges looks at when the checks ran, and runs them again when a rule or a locked story is newer. In a clone that was not fetched since, the ref can name an earlier commit than the event does, and the gates then judge against the ref: before a run by hand, run `git fetch`.
- `spl check tests` fails a pull request that drops a locked test file, so that HEAD has fewer of them than the merge base, whatever its labels, even when an approved exception covers the deletion (S-054).
- CI does not read what a record says: `spl check pr` still takes the `oracle-change-approved` label for an approved oracle change. The local gates trust the local refs and git configuration, so someone who rewrites `refs/remotes/origin/main` or `origin/HEAD` by hand can fool them, as any local check can be fooled; CI stays the authority.

