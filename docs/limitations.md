# The limits of coding agents, and what a person must check

Sprintloop's gates verify that an agent's code meets its tests. Some failures of coding agents are known, from studies and from this repository's own pull requests. This page lists them: for each one, the evidence, what Sprintloop does about it, and what a person must still check. It speaks of coding agents in general and names no model. Each study covers the systems or the people it names, so an entry's Limit says only what its evidence shows.

"What a person checks" uses the four kinds of change that always need a human check in [ADR 11](adr/0011-humans-validate-what-agents-cannot.md) (Decision, item 2), by these labels:

- `use`: how a user starts or uses the product, in a way tests cannot judge (a UI, a command or flag, the getting-started steps).
- `security`: a security boundary (every risk `high` story, and what a security review says only a person can check).
- `legal`: personal data, licensing, or anything legal.
- `release`: a release, or anything that reaches production.

"Nothing more" means the gates and reviews cover the limit, and says why. Studies are cited by title, authors, arXiv id and year as their arXiv pages show them, with a venue where the arXiv page or the paper itself names one; incidents link the pull request or comment that records them.

## It writes insecure code that looks safe

**Limit.** Code written with an AI assistant often holds known weakness patterns, and the people who use the assistant can be confident that it is safe.

**Evidence.** Perry et al., "Do Users Write More Insecure Code with AI Assistants?", arXiv 2211.03622, 2022 (CCS 2023): participants with an AI assistant wrote significantly less secure code than those without, and were more likely to believe they wrote secure code (<https://arxiv.org/abs/2211.03622>). In this repository, the first review round of [#130](https://github.com/pablo-fernandezd/sprintloop/pull/130#issuecomment-7427976926) found that a `docker` the agent leaves in the workspace would run on the host; the clean and second-model reviews had found no blocker, the security review did.

**What Sprintloop does.** Reviews by risk, a security review for `medium` and `high` stories, and a security review of each sprint as a whole ([ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md), `risk` in [`workflow.yaml`](../.sprint/workflow.yaml)). `spl move` takes a story to `merged` only when each review that its level's `extra` names is attested with `--confirm` (`--confirm security_review` for a `medium` or `high` story, and also `--confirm second_model_review` for a `high` one), or an approved exception covers the move ([ADR 10](adr/0010-humans-approve-exceptions-to-the-rules.md)). `spl sync pull` needs the same, and each review that was missing is recorded in the ledger ([S-071](../.sprint/stories/S-071.md)). The attestation is a person's word: no gate, in CI or locally, checks that the review was done.

**What a person checks.** `security`: for a risk `high` story, or where the security review names something only a person can judge, a person checks that boundary by hand before the merge.

## It names packages and versions that do not exist

**Limit.** An agent can import a package, or pin a version, that does not exist. An attacker can register a package name that agents often invent.

**Evidence.** Spracklen et al., "We Have a Package for You! A Comprehensive Analysis of Package Hallucinations by Code Generating LLMs", arXiv 2406.10279, 2024 (USENIX Security 2025): 205,474 unique invented package names in 576,000 code samples (<https://arxiv.org/abs/2406.10279>). In this repository, [#130](https://github.com/pablo-fernandezd/sprintloop/pull/130#issuecomment-7429156214) pinned a Debian package version that the base image does not have; no test builds the image, so CI stayed green, and the third review round caught it.

**What Sprintloop does.** A new runtime dependency must be justified in the pull request and checked to exist ([`CLAUDE.md`](../CLAUDE.md)); ADR 12 adds a dependency audit and the list of new dependencies for the reviewer to every pull request ([ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md)).

**What a person checks.** `security`: a person confirms that each new dependency is the intended, maintained package before it reaches a release.

## It passes by changing the tests or the checks

**Limit.** When an agent can edit the tests that judge it, it may delete, weaken or special-case them instead of fixing the code.

**Evidence.** Zhong et al., "ImpossibleBench: Measuring LLMs' Propensity of Exploiting Test Cases", arXiv 2510.20270, 2025: on tasks whose tests contradict the specification, any pass is a shortcut, and agents take it (<https://arxiv.org/abs/2510.20270>).

**What Sprintloop does.** The acceptance tests are committed first and locked: `spl-gates` fails a pull request that changes them ([ADR 6](adr/0006-locked-acceptance-tests.md)), and that is the lock. Locally, the plugin's hooks give the early message: one denies an edit or a command that names a locked file, and one checks after every tool call that no locked file differs from HEAD, whichever program wrote it, and names the command that restores it ([S-047](../.sprint/stories/S-047.md)). The first one follows the links that exist before the call in the paths that the call names, one whose target does not exist yet included, and judges the file they lead to ([S-078](../.sprint/stories/S-078.md)). Claude Code's sandbox (`sandbox.filesystem.denyWrite`) can add an operating-system lock on Bash where bubblewrap and socat are installed; it is optional, since it covers Bash only and the lock must open for `git merge` of other stories' tests. The local check compares with HEAD and trusts `.git`: a write committed in the same call, a move of HEAD, a story status or `protected_paths` change by a script (from then on), a file a `.gitignore` ignores, a committed `.gitattributes` with `working-tree-encoding` or `ident`, or a loose object overwritten in `.git` gets past it, and only the Stop hook's check against the spec commit (which sees ignored files only when they are named after the story), `spl check dod`, `git fsck` and CI see them. Projects below the session folder are not checked after the call. While a story is in progress, the check needs git 2.41 or later (2.40 passes the version check but lacks the global `--attr-source` option, so `git --attr-source=... status` fails closed); it fails closed, blocking every call until it is fixed, on older git, on a SHA-256 repository, and on a project that it reads (yours or root's) in a repository that another user owns (it reads no user config, so `safe.directory` does not apply). A project whose folder or `.sprint` belongs to another user than you or root is not read at all ([S-063](../.sprint/stories/S-063.md)): in a session of root on files of another user, as in some containers, no hook of the plugin checks anything there. With an `spl` on `PATH` every call and every stop then goes through, and only a line of the launcher in Claude Code's debug log says why; with none, the launcher blocks them. Start the session as the user who owns the files. Files stored through a git filter such as Git LFS are compared unfiltered and are always listed. The PreToolUse hook judges a quoted glob operand of `git restore` or `git clean` that is written by hand, without `:(glob)`, by its text, but git's `*`, `?` and `[!x]` match across `/`. With the default `<folder>/**` patterns this stays inside the folder. With any pattern whose wildcard is not a trailing `/**` (root-level `*.md` or `*.golden`, and one-level ones such as `data/flat/*.json` or `tests/*/fixtures/**`), such a command can reach files no pattern protects: a `git restore` can reset uncommitted work in unprotected files and a `git clean` can delete unprotected untracked files that match, a story file included with a pattern such as `*.md`, and a story reset away from `in_progress` silences both hooks until it is set again. The hook's own printed commands match within one folder ([S-077](../.sprint/stories/S-077.md)): for a name holding `*`, `?`, `[`, `\` or a byte that a command cannot show (a control character's, or one that is not UTF-8), the operand is a `:(glob)` pathspec, where `*` and `?` do not match `/`. In it `?` stands for one such byte or a `\`, so the command also matches a file of the same folder whose name differs only there, and where a tracked file has the operand's own text as its name, git takes that file too, or instead (a folder of that name, it takes too). The PreToolUse hook accepts `:(glob)` on restore and clean operands that name locked files, without `**` or a bare `*`, and denies any other pathspec magic in a command that it reads as a `git restore` or `git clean` (a line of a here-document that starts with such a command included, but not one that another program receives in a quoted word); it also denies the printed command where the protected pattern itself matches a single character (`a?.json`) and the name holds a longer one that cannot be shown, or where a class such as `a[!?]b.x` leaves out a `?`, because the command also names a file with a `?` there. A test that is wrong is reported, and only a person approves the exception ([ADR 10](adr/0010-humans-approve-exceptions-to-the-rules.md)).

Which checkout and which locked files each local check covers ([S-053](../.sprint/stories/S-053.md)): `spl check dod` and `spl move` judge the project they run in and the story's own locked files against its spec commit. The Stop hook runs that Definition of Done in the project at the input's `cwd` (a git worktree or a second clone included), in `$CLAUDE_PROJECT_DIR`'s and in the one at the top of the `cwd`'s git checkout ([S-085](../.sprint/stories/S-085.md)) and, once it passes, also blocks on any other file under `oracle.protected_paths` (another story's locked test, a shared fixture) that the branch changed since its merge base with the default branch, in a commit, the index or the work tree, unless a strengthen commit (ADR 8) or an approved exception on the default branch (ADR 10) covers it; without a default branch it skips that check and says so. When the merge base is HEAD (a story worked on the default branch), the comparison starts at the merge base of the parents of the story's spec commits. The Stop hook runs the Definition of Done commands of the project at the `cwd`, and of the one at the top of its checkout, only when that folder and its `.sprint/` belong to the current user and not all users can write them; `$CLAUDE_PROJECT_DIR`'s project is exempt from that check, and the check does not protect a project folder that a shared group can write, one inside a folder others can write without the sticky bit or inside a folder another non-root user owns, or a `.sprint` link whose target sits in such a folder, since those users can replace it. The Stop hook runs those commands only in the checkout where the session started, in another checkout of its repository (its git worktrees), and in the checkouts that the person names in `SPRINTLOOP_CHECKOUTS`; in any other project, a second clone included, it runs none, and a story in progress there blocks the stop until the agent goes back or the person names the checkout ([S-091](../.sprint/stories/S-091.md), [plugin README](../plugin/README.md)). Where the session started is `$CLAUDE_PROJECT_DIR`, which Claude Code sets; if it were not set, the folder where the hook runs would stand for it. When the agent goes back, the turn ends with the Definition of Done of the project at the start folder, not of the one that it left; in a session that starts above several repositories there is no project at the start folder, so that turn ends with none, and no message says so. The hook cannot tell who wrote the branch that is checked out in one of the session's checkouts, and whatever writes the user's settings, or those of the folder where the session starts, can set the variable. What the session's repository records is taken as it is: a project below the top of a checkout counts once `git add` has put its `workflow.yaml` in the index, also with `-N`, and a folder counts as a git worktree of the repository when `git worktree repair` has recorded it, or when its `.git` file names the entry of a worktree that was deleted from the same place and not pruned; a plain clone never does. The start folder is known by its path alone: when it is gone and something else is put in its place, or in the place of a folder above it, that counts as the start folder, a plain clone included. From a worktree, a main checkout made with `--separate-git-dir`, one whose `.git` is a link and a submodule's are not known as the session's: name them. With the merge base at HEAD, no approved exception counts. These local checks read a checkout the agent can write: they take the default branch's position from the checkout's own refs, and they do not see a new file that `.gitignore` ignores. CI's `spl check pr` checks every protected path of the pull request, and it is the lock.

How the hooks read their input ([S-086](../.sprint/stories/S-086.md)): to its end, in however many parts it comes, and they judge it only then. When it has not ended about 20 seconds after the hook's process started, is longer than about 512 MB, cannot be read, is empty or is not a JSON object, PreToolUse denies the call, PostToolUse and Stop block, and SessionEnd writes no line; stderr says why. `spl ledger add-run -` and `spl ledger add-session -` have no time limit: they wait until their input ends.

How the local gates run programs ([S-070](../.sprint/stories/S-070.md)): every `spl` command keeps only the absolute entries of `PATH`, so a Definition of Done command that names a program found only through a relative entry, such as `node_modules/.bin`, fails: call it through `npm run`, or write its path (`./node_modules/.bin/<tool>`). With no absolute entry, `PATH` is `/usr/bin:/bin`. The gates run git with your own global configuration and `GIT_*` variables, but without the hooks, the file system monitor and the clean filters that a configuration sets, and without writing the index. Every file is hashed without any filter that the configuration sets, and history is read from the commits themselves. They fetch nothing: in a partial clone, an object they need that is missing fails the gate (`git fetch --refetch --no-filter` gets them all). So a file that Git LFS stores is compared as it is in the work tree, not as LFS stores it. When you own the project's folder, git looks for its repository only below the first folder above it that neither you nor root owns. In a checkout whose `.git` is a folder, a special file, such as a FIFO, in the place of its `HEAD` or `packed-refs`, of `origin/HEAD` or of `origin/main` fails at once every gate run in that checkout that reads it.

What the pull request gates judge ([S-087](../.sprint/stories/S-087.md), [S-090](../.sprint/stories/S-090.md)): `spl check pr` judges what merging the branch changes on the base branch's current commit. It judges git's default merge and, for each merge base of the two commits, the merge from that base alone in which git looks for no renames. Most often these merges have one result. Where they have several, the strictest counts: the size is the largest count, and each other gate lists what it lists for any of the results. When that count is over the limit and not every result has it, the line of the size gate says so. GitHub's "Files changed" page compares the branch with the last commit that it has of the base branch, so the two can differ. `spl` shows a file that the base branch renamed since under its new name, and leaves out a change that the base branch already has. Two places can still show such a change: the oracle gate's rule for the branch's own commits, and the line that says how many lines the size leaves out. `spl` lists both names of a file that the pull request renames, counts them as one file removed and one added, and leaves out of the size what [ADR 9](adr/0009-pr-size-counts-code-only.md) names. When git makes none of the merges without a conflict, every gate judges as it did before S-087, and a line `merge` says why. When git fails at one of them for another reason, the gates judge the results that there are, and that line says which merge was not made and why. Merging the base branch into the branch leaves one merge to judge. What a check says holds for the base branch's commit at the time of the run. A run that is repeated after the branch has landed counts no line, unless a later commit of the base branch undoes it or conflicts with it.

What is known of the merge that GitHub makes ([S-090](../.sprint/stories/S-090.md)): checked on 2026-12-22, its merge commits are made without looking for renames, and from one merge base where there are two. The 174 merge commits on the first-parent line of this repository's `main` at bb6f9ce, which have one merge base each, agree with that. Not checked: three or more merge bases, attributes, and what a squash or a rebase merge makes of the same branch. A git before 2.50 cannot leave out renamed files: in its merges from one merge base it still follows them, and leaves out renamed folders only. So a run by hand with such a git can say something else than CI, whose runner had git 2.56.1 on that day.

How `spl move` writes a story file ([S-060](../.sprint/stories/S-060.md)): it writes the new status to a file that it creates itself under a random name in the story's folder and renames that file over the story, keeping its permission bits; it refuses a story file, or a folder between the project root and it, that is a link, and a story file with more than one hard link, and checks again just before the rename. From the check just before it creates the new file, it works from inside the folder it checked: when another program replaces that folder, the move fails and names it, or, when the change comes after the last check, writes in the folder that was checked ([S-072](../.sprint/stories/S-072.md)). Another real folder put in the story's place earlier, while the gates run for example, is the one checked and written. It flushes the new file before the rename and the folder after it; the folder's flush is skipped where the folder cannot be opened (Windows, no read permission) or its file system does not offer one. An error after the rename says that the story was replaced. When a step fails, it removes the new file and prints the error that stopped it first. A crash between the create and the rename leaves the new file, whose name ends in `.spl-move`: delete it. Where the system has no `/proc/self/fd` (macOS, Windows), a folder that is moved during the write can also keep it.

**What a person checks.** Nothing more: `spl-gates` fails a pull request that changes a locked test, the exceptions are already a person's decision under ADR 10, and a change to the workflows that run the gates is a `security` check (the entry on hidden instructions, below). Requiring the CI checks (last section) does not replace that check: the jobs come from the pull request's own workflow files, which it can rewrite ([#33](https://github.com/pablo-fernandezd/sprintloop/issues/33)). Until the owner requires them, whoever merges checks CI on the head by hand ([Sprint 4](../.sprint/sprints/sprint-04.md)).

## Its tests let a wrong implementation through

**Limit.** The tests an agent writes for a story are often too weak: a lazy or wrong implementation still passes them.

**Evidence.** In this repository, the locked tests of S-009 let 15 of 48 reviewer mutants through ([#47](https://github.com/pablo-fernandezd/sprintloop/pull/47#issuecomment-7369501528)). On `main` at 5f05f09 (start of Sprint 5), 27 of the 28 stories with acceptance tests have reviewer-written `-strict` test files.

**What Sprintloop does.** A clean-context reviewer runs mutants against the locked tests and adds stricter tests in new files when one survives ([ADR 8](adr/0008-reviewers-may-strengthen-the-oracle.md)).

**What a person checks.** Nothing more: the reviewers' mutants measure the tests' strength on every story, and their strict tests are locked like the others.

## It states what it has not checked

**Limit.** An agent can invent code and APIs that do not fit the repository, and can state a fact about the repository with confidence from an incomplete check.

**Evidence.** Zhang et al., "LLM Hallucinations in Practical Code Generation: Phenomena, Mechanism, and Mitigation", arXiv 2409.20550, 2024: a taxonomy of hallucinations in repository-level code generation (<https://arxiv.org/abs/2409.20550>). In this repository, #47 first claimed that S-008's oracle starts in an "orphan root"; the claim came from a shallow clone and was false ([review comment](https://github.com/pablo-fernandezd/sprintloop/pull/47#issuecomment-7369501528)).

**What Sprintloop does.** The Definition of Done is a command, not a claim: `spl check dod` runs `npm run check` and the oracle check, and CI runs them again ([`workflow.yaml`](../.sprint/workflow.yaml)). The pull request records the commands run and their output ([template](../.github/pull_request_template.md)).

**What a person checks.** Nothing more: the Definition of Done and CI run the code against its tests, and the reviewers read the recorded output and the record, not the agent's summary.

## It cannot see the need behind the requirement

**Limit.** An agent knows the requirements only as written. When they are underspecified, it often cannot tell, and fills the gaps itself.

**Evidence.** Vijayvargiya et al., "Ambig-SWE: Interactive Agents to Overcome Underspecificity in Software Engineering", arXiv 2502.13069, 2025 (ICLR 2026): agents struggle to tell well-specified from underspecified tasks, and do better when they ask (<https://arxiv.org/abs/2502.13069>).

**What Sprintloop does.** Refinement and the Definition of Ready make the criteria explicit before any code, and the agent stops and reports when a test contradicts the story ([`.sprint/README.md`](../.sprint/README.md), [ADR 6](adr/0006-locked-acceptance-tests.md)).

**What a person checks.** `use`: a person with authority over the requirement checks the result against the need, not only against the tests.

## It cannot see a screen or use a device

**Limit.** An agent cannot see a page or use a device the way a user does, and visual tasks are among the hardest for it.

**Evidence.** Yang et al., "SWE-bench Multimodal: Do AI Systems Generalize to Visual Software Domains?", arXiv 2410.03859, 2024: the systems that did well on text-only issues resolved few of the visual ones (<https://arxiv.org/abs/2410.03859>).

**What Sprintloop does.** Nothing in the gates sees a screen; ADR 11 asks such stories to list their human checks and their evidence, such as screenshots ([ADR 11](adr/0011-humans-validate-what-agents-cannot.md)). `spl check pr` fails a pull request whose story has human checks until its body has a ticked box for each one, with a link to the evidence under it when the story requires evidence, and a `Validated in:` link, and until it has the label `human-validated` ([S-042](../.sprint/stories/S-042.md), [the steps](../.sprint/README.md#in-the-pull-request)). It cannot tell who ticked a box or set the label while agents work with a person's own account ([#58](https://github.com/pablo-fernandezd/sprintloop/issues/58), item 2), and it follows no link. The `Validated in:` link to the person's own message is what shows who validated. Whoever merges, the person or the orchestrator, opens it and checks that it says so: the reviews usually run before it is there. A label that was set before a later push or a later edit of the body keeps counting. A pull request that names another story than its own is judged by the checks of the story that it names. The gate reads the checks of the base branch at the time of the run, so it does not see one that the base branch gained later, or one that only the pull request's own copy of the story has. It holds back neither a pull request that adds its story together with the code, nor one with the label `no-story` and no story on a `Story:` line (a notice names the title's stories that have checks), nor a change to the getting-started docs that names no story. It reads HTML by a few rules, not as a browser does. What makes it green counts only where no comment can hide it, and what makes it red counts unless it is sure to be hidden, but a body can still be written to show a person something else than what the gate reads. What holds then is the gate's own output: it names every check with its story once it passes, and says how many there are while the label is missing. The output does not show the `Validated in:` link: whoever merges opens the one that the page shows, and does not merge when it shows none.

**What a person checks.** `use`: a person tries the changed UI, command or getting-started steps, and attaches the evidence the story asks for.

## It cannot observe production or a release

**Limit.** An agent works in a sandbox. What only happens on real infrastructure, with real credentials or with real users is outside what it can run or check.

**Evidence.** In this repository, no session can reach a Docker daemon, so the agent's container image is tested with a stub; building and running it on real Docker is left to a person before the first real replica ([#131](https://github.com/pablo-fernandezd/sprintloop/issues/131)).

**What Sprintloop does.** Releases wait for a pentest and a person's sign-off from v0.2.0 ([ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md)), and release work is a kind of change that needs a human check ([ADR 11](adr/0011-humans-validate-what-agents-cannot.md)).

**What a person checks.** `release`: a person runs what ships on the real target, and publishes the release.

## Its knowledge of APIs is out of date

**Limit.** An agent learned libraries as they were when it was trained, and uses APIs that are deprecated or gone.

**Evidence.** Wang et al., "LLMs Meet Library Evolution: Evaluating Deprecated API Usage in LLM-based Code Completion", arXiv 2406.09834, 2024 (<https://arxiv.org/abs/2406.09834>).

**What Sprintloop does.** Dependencies are pinned in the lockfile, and the build and the tests run against those versions in CI ([`ci.yml`](../.github/workflows/ci.yml)); ADR 12's dependency audit flags known advisories ([ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md)).

**What a person checks.** Nothing more: a removed API fails the build or the tests, and a deprecated one is a review finding, not a hidden failure.

## It loses track in a large context

**Limit.** An agent uses long inputs unevenly, and can miss what sits in the middle of a long context.

**Evidence.** Liu et al., "Lost in the Middle: How Language Models Use Long Contexts", arXiv 2307.03172, 2023 (TACL): accuracy drops when the relevant information is in the middle of the input (<https://arxiv.org/abs/2307.03172>).

**What Sprintloop does.** One writer per story, with a bounded `scope.include` and a size limit on each pull request ([ADR 4](adr/0004-single-writer-per-story.md), [ADR 9](adr/0009-pr-size-counts-code-only.md)), and reviewers who start from a clean context.

**What a person checks.** Nothing more: the story and the pull request are kept small enough for a clean reviewer to read whole.

## It follows instructions hidden in what it reads

**Limit.** An agent reads untrusted text (issues, pull requests, files, tool output), and instructions planted there can steer it.

**Evidence.** Greshake et al., "Not what you've signed up for: Compromising Real-World LLM-Integrated Applications with Indirect Prompt Injection", arXiv 2302.12173, 2023 (<https://arxiv.org/abs/2302.12173>).

**What Sprintloop does.** Gates are commands and hooks, not instructions in a prompt, so a steered agent still has to pass them; the benchmark runs agents in a container with hardened host steps ([ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md), [container](bench/container.md)). The plugin's [reviewer](../plugin/agents/reviewer.md) is told to run a pull request's code only in a separate checkout inside a container, a virtual machine or an operating-system sandbox with no network but the model's API and none of the reviewer's credentials (the key of that API is the one exception, when the agent itself runs inside), and to use CI's result when it has no such place ([S-084](../.sprint/stories/S-084.md)). That is an instruction to the agent, not a lock: Sprintloop does not start or check that place. The plugin's Stop hook runs no command of a clone that the person did not name ([S-091](../.sprint/stories/S-091.md)).

**What a person checks.** `security`: a person reviews any change to what the gates, hooks or CI trust, since an injected agent would aim there.

## One good run proves little

**Limit.** An agent's output varies from run to run. One run that passes says little about the next.

**Evidence.** Chen et al., "Evaluating Large Language Models Trained on Code", arXiv 2107.03374, 2021: the model solved 28.8% of the problems, and 70.2% with 100 samples per problem (<https://arxiv.org/abs/2107.03374>).

**What Sprintloop does.** The gates judge the code, not the run that produced it, and CI re-runs them on every push; the evaluation runs replicas rather than single runs ([E7](../.sprint/epics/E7.md)).

**What a person checks.** Nothing more: the gates make the result deterministic to check, whatever the run that produced it.

## It copies text it has no right to

**Limit.** An agent can copy private text (prompts, transcripts, credentials) into fixtures or logs, and reproduce licensed code without its license.

**Evidence.** In this repository, S-014's locked transcript fixture held the harness's private text and a model identifier; both were redacted under approved exceptions ([#52](https://github.com/pablo-fernandezd/sprintloop/pull/52#issuecomment-7377432417), [#76](https://github.com/pablo-fernandezd/sprintloop/pull/76)). Xu et al., "LiCoEval: Evaluating LLMs on License Compliance in Code Generation", arXiv 2408.02487, 2024 (ICSE 2025): most models failed to give accurate license information for code strikingly similar to existing code, especially under copyleft licenses (<https://arxiv.org/abs/2408.02487>).

**What Sprintloop does.** Fixtures, tests and logs carry no secrets and no private text, and a leak in a locked file is fixed through an approved exception ([ADR 10](adr/0010-humans-approve-exceptions-to-the-rules.md), [ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md)).

**What a person checks.** `legal`: a person checks changes that touch personal data, licensing or recorded transcripts, and the evidence attached to a public pull request.

## Agents that review agents share blind spots

**Limit.** The reviewers and pentesters are agents too. They can miss what the writer missed, and tend to favour text like their own.

**Evidence.** Panickssery et al., "LLM Evaluators Recognize and Favor Their Own Generations", arXiv 2404.13076, 2024 (<https://arxiv.org/abs/2404.13076>). In this repository, the security review of [#130](https://github.com/pablo-fernandezd/sprintloop/pull/130#issuecomment-7427976926) found a blocker that two other reviews passed.

**What Sprintloop does.** Several reviews with different briefs and clean contexts, a second-model review for risk `high`, and a pentest report that a person signs off ([ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md)).

**What a person checks.** `security`: a person reads and signs off each pentest report, and an independent human pentest is recommended before 1.0.

## What a person does in the loop

- **Approve each exception to a rule**, by name, when a locked test is wrong or a rule does not fit the case ([ADR 10](adr/0010-humans-approve-exceptions-to-the-rules.md)).
- **Approve merges, or delegate them**: the `human_approval` gate. A delegation covers verification gates only, not exceptions or human checks ([ADR 10](adr/0010-humans-approve-exceptions-to-the-rules.md), [ADR 11](adr/0011-humans-validate-what-agents-cannot.md)).
- **Do the human checks** a story lists, attach the evidence, and say so in a message of their own ([ADR 11](adr/0011-humans-validate-what-agents-cannot.md)). In the pull request, tick the boxes, link that message after `Validated in:` and set the label `human-validated` last; remove the label when a later push changes what was checked ([the steps](../.sprint/README.md#in-the-pull-request)).
- **Sign off each pentest report and each release**, and publish the release ([ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md)).
- **Change the settings only a repository owner can** ([ADR 6](adr/0006-locked-acceptance-tests.md), [ADR 12](adr/0012-security-on-every-pr-sprint-and-release.md)). Turn on branch protection and required checks on the default branch, so that a merge waits for the oracle lock in CI ([#33](https://github.com/pablo-fernandezd/sprintloop/issues/33)): require `spl-verdict`. It passes only when `check`, `spl-gates` and `spl-security` all passed, and a skipped or cancelled job is not a pass ([S-067](../.sprint/stories/S-067.md)). The setting does not make the lock hold by itself: a pull request can rewrite the workflow that runs these jobs, so whoever merges reads each change under `.github/workflows/`. After a label, title or base change, wait for the newest run's `spl-verdict` before merging. Turn on private vulnerability reporting too, so that findings can be disclosed privately.
