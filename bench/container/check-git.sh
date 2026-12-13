#!/bin/sh
# Fails the image's build when the git on PATH is older than 2.41 (S-059,
# docs/bench/container.md). While a story is in progress, the oracle hook runs
# `git --attr-source=<commit> status` and refuses an older git (S-047,
# src/hooks/protect-oracle/state.ts), so a `full` run would be blocked on its
# first tool call. It reads `git version` like gitSupportsAttrSource
# (src/gates/pr/check.ts: major and minor after "git version") but more strictly:
# one line, anchored at its start, and 2.41 as the floor where that function
# accepts 2.40; anything else it cannot read fails closed.
set -u
floor="2.41"
fail() {
  echo "check-git.sh: git $floor or later is needed (the oracle hook passes --attr-source to git); $1" >&2
  exit 1
}
if ! out=$(git version 2>/dev/null); then
  fail "\`git version\` failed or found no git"
fi
case $out in
  *"
"*) fail "found \"$out\", which is not one line" ;;
esac
# A space after the output, so that the minor's digits are always followed by a non-digit.
parsed=$(printf '%s \n' "$out" | sed -n 's/^git version \([0-9]\{1,6\}\)\.\([0-9]\{1,6\}\)[^0-9].*$/\1 \2/p')
major=${parsed% *}
minor=${parsed#* }
if [ -z "$parsed" ]; then
  fail "found \"$out\", which does not read as git version X.Y"
fi
if [ "$major" -gt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -ge 41 ]; }; then
  echo "check-git.sh: $out meets the floor, $floor"
  exit 0
fi
fail "found \"$out\""
