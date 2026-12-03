# Contributing

Sprintloop is developed with the method it implements. The short version:

1. Pick a story from `.sprint/stories/` whose `status` is `refined` and whose dependencies are merged. Comment on its GitHub issue to take it.
2. Branch `s-NNN-short-name` from `main`.
3. Commit the acceptance tests first (`test(S-NNN): ...`). They must fail.
4. Implement until `npm run check` is green. Do not edit the acceptance tests from step 3; if they are wrong, open a discussion on the story.
5. Open a pull request using the template. A maintainer approves every PR during the MVP.

New ideas go in as a GitHub issue with the **Story** template; maintainers refine them into `.sprint/stories/` during sprint planning.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) with the story id as scope and a `Story: S-NNN` trailer.

Requirements: Node 22 and git 2.40 or later. The pull request gates (`spl check pr`, S-010) read git attributes from the merge base with `--attr-source`, which older git lacks (Ubuntu 22.04 ships 2.34, Xcode 2.39), so their tests and `npm run check` fail there.

`npm ci` installs Claude Code (`@anthropic-ai/claude-code`) as a devDependency, for the plugin tests and CI. It is not open source: it is © Anthropic PBC and used under Anthropic's Commercial or Consumer Terms. Sprintloop does not redistribute it.

By contributing you agree that your contributions are licensed under the Apache License 2.0.
