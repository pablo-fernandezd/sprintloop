#!/bin/sh
# Sprintloop hook launcher: finds `spl` for the project and runs `spl hook <event>`.
# Usage: spl-hook.sh pre-tool-use | post-tool-use | stop | session-end   (hook JSON on stdin)
#
# Where `spl` comes from, walking up from $CLAUDE_PROJECT_DIR (else the working directory) to
# the nearest folder that holds .sprint/:
#   1. node_modules/.bin/spl there (sprintloop as a devDependency);
#   2. node dist/cli.js there, when that package.json is named "sprintloop" (Sprintloop itself);
#   3. spl on PATH.
# Fail closed: if no spl is found, or spl ends with anything but 0 or 2 (no Node, a crash, a
# signal), the reason goes to stderr and the launcher exits 2, which denies the tool call, blocks
# after it, or blocks the stop.

event=$1

fail() {
  printf 'Sprintloop %s hook failed closed: %s\n' "$event" "$1" >&2
  exit 2
}

case $event in
  pre-tool-use | post-tool-use | stop | session-end) ;;
  *) fail "unknown event '$event'" ;;
esac

dir=${CLAUDE_PROJECT_DIR:-$PWD}
case $dir in
  /*) ;;
  *) dir=$PWD/$dir ;;
esac
root=
while :; do
  if [ -d "$dir/.sprint" ]; then
    root=$dir
    break
  fi
  parent=$(dirname -- "$dir")
  [ "$parent" = "$dir" ] && break
  dir=$parent
done

if [ -n "$root" ] && [ -x "$root/node_modules/.bin/spl" ]; then
  set -- "$root/node_modules/.bin/spl"
elif [ -n "$root" ] && [ -f "$root/dist/cli.js" ] && [ -f "$root/package.json" ] &&
  node -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
process.exit(p !== null && p.name === "sprintloop" ? 0 : 1)' -- "$root/package.json" 2>/dev/null; then
  set -- node -- "$root/dist/cli.js"
elif command -v spl >/dev/null 2>&1; then
  set -- spl
else
  fail "spl was not found (install sprintloop as a devDependency or put spl on PATH)"
fi

# Keep spl's stdout until its exit code is known, so a crash cannot pass half an answer.
out=$("$@" hook "$event")
code=$?
case $code in
  0 | 2)
    [ -n "$out" ] && printf '%s\n' "$out"
    exit "$code"
    ;;
  *) fail "spl hook $event exited with code $code" ;;
esac
