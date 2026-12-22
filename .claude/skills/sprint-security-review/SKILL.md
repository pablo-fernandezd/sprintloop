---
name: sprint-security-review
description: Review the security of everything one Sprintloop sprint merged, read together (ADR 12, level 3), and record it in the sprint file and the threat model. Use at the sprint review, before the sprint closes.
argument-hint: <sprint number>
disable-model-invocation: true
---

Security review of sprint $0. The rules of engagement bind every step below.

## Steps

1. Read `docs/security/rules-of-engagement.md` before anything else, and follow it in every step. If a step below would break it, do not take it, and tell the person.
2. Name the range of commits that the sprint merged, `<from>..<to>`, both as commit ids. `<from>` is where the previous sprint's review ended: the second commit of `range` in its sprint file, or the one its text names. `<to>` is the tip of `main` after the sprint's last story merged. List the range with `git log --first-parent --oneline <from>..<to>`, and check that it holds every merged story of the sprint. Tell the person the range before you go on.
3. Make a sandbox with `mktemp -d`, outside the repository. Make one clone there for each part, so that no reviewer changes what another reads: `git clone --no-local --template= <local clone> <sandbox>/<part>`. Check out `<to>` in each, and remove its remotes. Notes, probes and private details stay in the sandbox; none of them is committed.
4. Start one `security-reviewer` agent for each part of `docs/security/threat-model.md`. Give each one the range, the sandbox, its own clone, its part, `docs/security/threat-model.md` and `docs/security/secure-coding.md`:
   - `ci`: CI and the pull request judge;
   - `plugin`: the plugin, its hooks and the local CLI;
   - `harness`: the evaluation harness.
5. Gather the findings. Merge the ones that two reviewers found, and give each its final id: `F$0-1`, `F$0-2`, and so on. Check each severity and whether it can be exploited on `main`. When in doubt, it can.
6. Sort them by Disclosure (ADR 12), and show the person the sorted list before anything is filed:
   - **Private:** a finding that can be exploited on `main`, of any severity, and every `high` and `critical` one. Write its details to `<sandbox>/private/<id>.md`, and ask the person to record it in a draft GitHub security advisory or the channel `SECURITY.md` names. Until its fix merges it appears in the sprint file only by `id`, `severity`, `status` and `exploitable`. Never put anything else about it in the sprint file's body, the threat model, a commit, an issue, a pull request or a log.
   - **Public:** every other finding. When the person agrees with the list, file it with `gh` as a public issue labelled `security`, and keep the issue's number. The Disclosure section of the rules of engagement allows these issues, so step 1 does not stop them.
7. Write the `security_review` block in the front matter of sprint $0's file in `.sprint/sprints/`, in the format of `docs/security/sprint-reviews.md`: `range`, and `findings`, each with `id`, `severity`, `status` (`open` or `fixed`) and `exploitable`. A public finding also has its `title`, its `surface` (`ci`, `plugin` or `harness`) and its `issue`. A fixed one has `fixed_in`, the link to its pull request, and `fixed_sprint`.
8. Update `docs/security/threat-model.md` with the changes that the reviewers returned: the commit it describes, each part, and an entry under Changes. A private finding stays out of it until its fix merges.
9. Run `spl check sprint sprint-$0`. When it names an open `high` or `critical` finding, ask the person: fix it before the sprint closes, or approve carrying it (ADR 10). The fix of a private finding goes through the advisory's private fork, with no detail in a story or an issue until it merges (`SECURITY.md`). Only the person can approve. Record their approval in `carried` (`id`, `by`, `on`, and `in`: the link to their own message or decision card), and run the check again.

Once the pull request that fixes a finding has merged, and not before, set its `status` to `fixed` in the same sprint file, with `fixed_in` and `fixed_sprint`. Its title and surface may be added then.

## Stop when

- `spl check sprint sprint-$0` has run and you have shown its output. While it fails, the sprint does not close.
- A step would break a rule of engagement, a probe reached something outside its sandbox, or a reviewer found a real credential or an exploitable `critical`: stop, and tell the person before anything else. A credential is reported by file, line and kind, never its value.
- The range cannot be named, or a merged story of the sprint is not in it: say what is missing.

## Output

```
Sprint: $0
Range: <from>..<to> (<n> pull requests)
Rules of engagement: followed | stopped at <rule>
Findings: <n> (critical <n>, high <n>, medium <n>, low <n>, hardening <n>)
Private: <ids, no detail>, recorded by the person: yes | no | none
Public: <id> #<issue>, ... | none
Threat model: updated | no change
Carried: <ids>, approved in <link> | none
spl check sprint sprint-$0: pass | fail (<first line>)
```
