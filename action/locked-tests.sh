#!/usr/bin/env bash
# The locked-test step of the spl-gates action (S-022 AC2). Installs and builds the head, runs its
# tests with the Vitest configuration and setup files of the pull request's base commit, writes a
# JSON report, and checks with `spl check tests`, built from trusted code, that every locked test
# ran and passed.
#
# Everything this script trusts is settled before any code of the head runs: the bootstrap
# decision, the absolute path of node and a digest of the trusted build. The digest is checked
# again right before `spl check tests`, so that head code that edits the judge fails the job. Code
# written to attack the job can still win (sudo, forging the report); see the story's Notes.
#
# Bootstrap: a trusted source without action/vitest-locked.config.mjs is from before S-022 and its
# spl has no `check tests`. Then this run uses the head's build and runner file, with a warning.
set -euo pipefail
# One compound command: bash reads all of it before it runs, so head code cannot rewrite the rest.
{

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
trusted="$(cd -P "${SPL_SOURCE:-$here/..}" && pwd)"
head="$(cd -P "${SPL_DIR:-.}" && pwd)"
base="$(cd -P "$SPL_RUNNER_BASE/${SPL_DIR:-.}" && pwd)"
node="$(command -v node)"
cli="$trusted/dist/cli.js"
runner="$trusted/action/vitest-locked.config.mjs"

# The whole trusted folder (the build, its install, the runner file, the base's Vitest config and
# setup files): files by content, links by target, folders by name; anything else is a change.
digest() {
  (cd "$trusted" && find . \( -type f -exec sha256sum {} + \) -o \( -type l -printf '%p -> %l\n' \) \
    -o \( -type d -printf '%p/\n' \) -o -printf 'not a file: %p\n') | LC_ALL=C sort | sha256sum
}

if [ -f "$runner" ]; then
  # A base with S-022: its spl must have the command, or the job fails (no fallback).
  if ! help="$(env -u NODE_OPTIONS "$node" "$cli" check tests --help 2>&1)" ||
    grep -q '^Usage: .*check \[options\] \[command\]' <<<"$help"; then
    echo "::error title=spl-gates::The spl built from $trusted has action/vitest-locked.config.mjs but no working 'spl check tests'."
    exit 1
  fi
  # Vite leaves an empty node_modules/.vite-temp/ when the runner file loads the base's config.
  if [ -d "$trusted/node_modules" ]; then mkdir -p "$trusted/node_modules/.vite-temp"; fi
  trusted_digest="$(digest)"
else
  echo "::warning title=spl-gates::Bootstrap: $trusted has no action/vitest-locked.config.mjs, so its spl has no 'spl check tests' (a base from before S-022). This run checks the locked tests with the pull request's own spl and runner file, which the pull request can change."
  cli="$head/dist/cli.js"
  runner="$here/vitest-locked.config.mjs"
  trusted_digest=""
fi

# Hash, before head code can plant objects in .git: the git and work folders, and the head and base
# commits' trees (names, modes, ids) and every blob's contents (cat-file: no attribute hides one).
tree() { git -C "$head" rev-parse --show-toplevel --absolute-git-dir 2>&1; for rev in "${SPL_HEAD_SHA:-HEAD}" "$SPL_BASE_SHA"; do { git -C "$head" --no-replace-objects ls-tree -r -z "$rev"; git -C "$head" --no-replace-objects ls-tree -r --object-only "$rev" | git -C "$head" --no-replace-objects cat-file --batch; } 2>/dev/null || echo "unreadable $rev"; done | sha256sum; }
head_tree="$(tree)"

# From here on, code of the head runs: its install scripts, its build and its tests.
rm -f "$SPL_REPORT"
cd "$head"
npm ci --no-audit --no-fund
npm run build --if-present
status=0
SPL_RUNNER_BASE="$base" ./node_modules/.bin/vitest run --config "$runner" \
  --reporter=default --reporter=json --outputFile.json="$SPL_REPORT" || status=$?
echo "Vitest exited with $status; spl check tests decides whether the locked tests passed."

if [ "$(tree)" != "$head_tree" ]; then
  echo "::error title=spl-gates::The head or base commit's tree changed while the head's code ran. The job fails."
  exit 1
fi
if [ -n "$trusted_digest" ] && [ "$(digest || echo failed)" != "$trusted_digest" ]; then
  echo "::error title=spl-gates::The trusted spl build in $trusted changed while the head's code ran. The job fails."
  exit 1
fi
env -u NODE_OPTIONS "$node" "$cli" check tests --report "$SPL_REPORT" --base "$SPL_BASE_SHA" \
  ${SPL_HEAD_SHA:+--head "$SPL_HEAD_SHA"} --dir "$head"
exit
}
