# Sprint security reviews

ADR 12, level 3. At each sprint review, security reviewers read everything the sprint merged as a whole, one for each part of the [threat model](threat-model.md). The `sprint-security-review` skill (`.claude/skills/`) runs the review under the [rules of engagement](rules-of-engagement.md) with the `security-reviewer` agent (`.claude/agents/`). The record is a `security_review` block in the front matter of the sprint's file. `spl check sprint sprint-N` checks it, and `spl report` counts its findings.

The reviews of Sprints 5 and 6 were run by hand, before this format. Their files keep their own tables and text, have no block, and are not counted.

## Format

```yaml
---
id: sprint-07
security_review:
  range: 75d1494..ecb6e55
  findings:
    - id: F7-1
      severity: high
      status: open
      exploitable: true
    - id: F7-2
      severity: hardening
      status: open
      exploitable: false
      title: The summary does not say which base it was built from
      surface: ci
      issue: 300
    - id: F7-3
      severity: medium
      status: fixed
      exploitable: true
      fixed_in: https://github.com/pablo-fernandezd/sprintloop/pull/301
      fixed_sprint: 7
  carried:
    - id: F7-1
      by: <the person's name>
      on: 2027-01-08
      in: https://<the person's own message or decision card>
---
```

In this example F7-1 is private, F7-2 is public and F7-3 is fixed. The front matter of a file with a block holds no comment.

- **`range`**: the first and last commit of what was reviewed, as `<from>..<to>`, each 7 to 40 hexadecimal digits. Branches and tags are refused, because they can move.
- **`findings`**: a list, empty when the review found nothing. Each finding has:
  - `id`: `F<sprint>-<n>`, with the number of the sprint whose review found it, unique in the file;
  - `severity`: `critical`, `high`, `medium`, `low` or `hardening`;
  - `status`: `open` or `fixed`;
  - `exploitable`: `true` when it could be exploited on `main` when it was found, else `false`;
  - `title`, `surface` (`ci`, `plugin` or `harness`) and `issue` (the number of its public issue), for a finding that is public;
  - `fixed_in` (`https://github.com/<owner>/<repo>/pull/<n>`) and `fixed_sprint` (the number of the sprint that fixed it), for a fixed one, and only for it.
- **`carried`**: optional. One entry for each open `high` or `critical` finding that the maintainer lets the sprint close with, holding `id`, `by`, `on` (`YYYY-MM-DD`) and `in`, a link to their own message or decision card (ADR 10). An entry stays when its finding is fixed later: it is the record of the decision.

The file stays the record after the sprint. When a later sprint fixes a finding, its entry here becomes `fixed`, with that sprint in `fixed_sprint`.

## Disclosure

The repository is public. An open finding that can be exploited on `main`, of any severity, and every open `high` or `critical` one, is private until its fix merges (ADR 12, Disclosure). The person records it in a draft GitHub security advisory or the channel [`SECURITY.md`](../../SECURITY.md) names. The sprint file holds only its `id`, `severity`, `status` and `exploitable`. Every other finding is a public issue labelled `security`.

## What `spl check sprint` checks

`spl check sprint sprint-N` (with `--dir` for another project root; zero padding is ignored) exits 0 and prints each finding by id, severity and status when the sprint may close. It exits 1, and names the problem, when:
- there is no sprint file, or more than one, or it is a link, has another hard link, is not a regular file, or is over 1 MB;
- the front matter is not valid YAML, or is over 256 KiB, or has no `security_review` block;
- the front matter has a block and holds a comment, an anchor or a tag: a comment could describe a private finding;
- the block does not have the format above: an unknown key, severity, status or surface, a repeated id, an id of another sprint, a `fixed_sprint` before the sprint that found it, or a fixed finding without its pull request or sprint;
- a private finding holds a `title`, a `surface` or an `issue`;
- an open `high` or `critical` finding is not in `carried`, or an entry of `carried` is not complete.

**What it cannot check.** It reads the front matter only, so a private finding's details in the body, or in another finding's title, are the reader's to catch. It does not ask git or GitHub whether a commit, an issue or a pull request exists. It cannot tell who approved carrying a finding: the link to the person's own message shows that, and the reviewer of the sprint review's pull request opens it.

## In the sprint report

When at least one sprint file has a block, `spl report sprint-N` shows a table of security findings, by severity:
- **Recorded at the review**: the findings in sprint N's own file; `no data` when it has no block;
- **Fixed in the sprint**: the findings of any sprint whose `fixed_sprint` is N;
- **Open now (all sprints)**: the findings of any sprint that are open in the files today.

It shows counts only. A sprint file whose block cannot be read, or whose sprint has another file, is named under Problems, its findings are not counted, and the command exits 1.
