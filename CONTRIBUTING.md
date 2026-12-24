# Contributing

Sprintloop is developed with the method it implements. The short version:

1. Pick a story from `.sprint/stories/` whose `status` is `refined` and whose dependencies are merged. Comment on its GitHub issue to take it.
2. Branch `s-NNN-short-name` from `main`.
3. Commit the acceptance tests first (`test(S-NNN): ...`). They must fail.
4. Implement until `npm run check` is green. Do not edit the acceptance tests from step 3; if they are wrong, open a discussion on the story.
5. Open a pull request using the template. A maintainer approves every PR during the MVP.

If you review a pull request, run its code (install scripts, build, tests, any script or program of the checkout) only in a separate checkout inside a container, a virtual machine or an operating-system sandbox that has no network and none of your credentials: no token, `gh` login, git credential helper, SSH key or cloud key. Make that checkout a separate clone, not a `git worktree` of yours. With the Sprintloop plugin, start the session in your own checkout, not in that clone, and do not name the clone in `SPRINTLOOP_CHECKOUTS`: the Stop hook then runs none of its commands. An agent that itself runs inside may reach its model's API. That API's key is then the one credential there: best held by a proxy, or with a spending limit. Install the dependencies in that same place, without the pull request's `.npmrc`, with `npm ci --ignore-scripts` and the flags `--no-bin-links --git=false --script-shell=/bin/false`, so that no script runs before the network is cut. Then cut the network before any of its code runs (`npm rebuild` without those flags, the build, the tests). Compare with the pull request's head commit, fetched and not checked out in your own checkout. Without such a place, read the code and take the checks' result from CI, after a look at any change under `.github/` and `action/`, which decide what CI runs. Reading files, and git commands that run no code of the pull request, need no such place.

New ideas go in as a GitHub issue with the **Story** template; maintainers refine them into `.sprint/stories/` during sprint planning.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) with the story id as scope and a `Story: S-NNN` trailer.

A command of `spl` loads the code that does its work only when it runs, so that a hook, which starts at every tool call, stays fast (S-089). When you add or change a command:

- Declare its name, options and description where `createProgram()` (`src/program.ts`) loads them: in `src/cli/commands/<name>.ts` for `hook`, `init`, `ledger` and `move`, whose work has files of its own in `src/cli/`, and in `src/cli/<name>.ts` for the others.
- In such a file, import the work with `await import(...)` inside `.action(async ...)` or a function that it awaits, before the command prints, changes or starts anything: a Definition of Done can rebuild `dist/` while `spl` runs it. Import types with `import type { ... }`: `import { type ... }` still loads the file.
- Register a gate with a check in code (`registerGate`) in `src/cli/move.ts`, where the others are, and not in `createProgram()`.

`tests/acceptance/S-089.lazy-commands.test.ts` checks what the commands load.

Requirements: Node 22 (22.15 or later) and git 2.41 or later. The acceptance tests of S-089 list what a process loads with `module.registerHooks`, which came with Node 22.15. The pull request gates (`spl check pr`, S-010) read git attributes from the commit that they compare with, through `--attr-source`, which older git lacks (Ubuntu 22.04 ships 2.34, Xcode 2.39), so their tests and `npm run check` fail there.

`npm ci` installs Claude Code (`@anthropic-ai/claude-code`) as a devDependency, for the plugin tests and CI. It is not open source: it is © Anthropic PBC and used under Anthropic's Commercial or Consumer Terms. Sprintloop does not redistribute it.

By contributing you agree that your contributions are licensed under the Apache License 2.0.
