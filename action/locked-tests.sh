#!/usr/bin/env bash
# The locked-test step of the spl-gates action (S-022 AC2). Runs the head's tests with the Vitest
# configuration and setup files of the pull request's base commit, writes a JSON report, and checks
# with `spl check tests`, built from trusted code, that every locked test ran and passed.
#
# Bootstrap: a trusted spl from before S-022 has no `check tests` and no runner file. Then this run
# uses the head's build and this folder's runner file, with a warning; nothing else falls back.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
trusted="$(cd "${SPL_SOURCE:-$here/..}" && pwd)"
head="$(cd "${SPL_DIR:-.}" && pwd)"
base="$(cd "$SPL_RUNNER_BASE/${SPL_DIR:-.}" && pwd)"
cli="$trusted/dist/cli.js"
runner="$trusted/action/vitest-locked.config.mjs"

# An spl without the command fails, or (commander) prints the help of `spl check` itself.
if ! help="$(node "$cli" check tests --help 2>&1)" ||
  grep -q '^Usage: .*check \[options\] \[command\]' <<<"$help"; then
  reason="the spl built from $trusted has no 'spl check tests'"
elif [ ! -f "$runner" ]; then
  reason="$trusted has no action/vitest-locked.config.mjs"
else
  reason=""
fi
if [ -n "$reason" ]; then
  echo "::warning title=spl-gates::Bootstrap: $reason (a base from before S-022). This run checks the locked tests with the pull request's own spl and runner file, which the pull request can change."
  cli="$head/dist/cli.js"
  runner="$here/vitest-locked.config.mjs"
fi

rm -f "$SPL_REPORT"
cd "$head"
status=0
SPL_RUNNER_BASE="$base" ./node_modules/.bin/vitest run --config "$runner" \
  --reporter=default --reporter=json --outputFile.json="$SPL_REPORT" || status=$?
echo "Vitest exited with $status; spl check tests decides whether the locked tests passed."
node "$cli" check tests --report "$SPL_REPORT" --base "$SPL_BASE_SHA" --dir "$head"
