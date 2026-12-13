#!/bin/sh
# Sprintloop hook launcher: finds `spl` for the project and runs `spl hook <event>`.
# Usage: spl-hook.sh pre-tool-use | post-tool-use | stop | session-end   (hook JSON on stdin)
#
# Where `spl` comes from, walking up from $CLAUDE_PROJECT_DIR (else the working directory) to
# the nearest folder that holds .sprint/:
#   1. node_modules/.bin/spl there (sprintloop as a devDependency);
#   2. node dist/cli.js there, when that package.json is named "sprintloop" (Sprintloop itself);
#   3. spl on PATH.
# The walk starts from the folder's physical path (`pwd -P`, so no link is on the way) and runs
# nothing from a folder that the current user or root does not own, or that its group or others
# can write: every folder it visits, the found folder and its .sprint/ (through a link, its
# target) must pass, or the walk stops there and spl comes from PATH (3). PATH keeps only its
# absolute entries, so no program is started from the working directory.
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

# Keep only PATH's absolute entries: an empty or relative one names the working directory.
# Splitting on IFS also drops empty entries; `set -f` keeps a `*` in an entry literal.
abs_path=
old_ifs=$IFS
IFS=:
set -f
for entry in $PATH; do
  case $entry in
    /*) abs_path=${abs_path:+$abs_path:}$entry ;;
  esac
done
set +f
IFS=$old_ifs
# An empty PATH also names the working directory, so with no absolute entry use one that holds
# no program.
PATH=${abs_path:-/dev/null}
export PATH

uid=$(id -u 2>/dev/null) || uid=

# owned_safe <ls -ld option> <path>: the path is a folder owned by the current user or root that
# neither its group nor others can write. `ls -ldn` (numeric owner) is POSIX, unlike `stat`, whose
# options differ between GNU and BSD. The mode string's 6th and 9th characters are group-write
# and other-write; a sticky folder that others can write (/tmp) fails on purpose. A mode with
# any mark but `.` (security context) or `@` (extended attributes) after it, such as `+` for an
# access control list, fails too.
owned_safe() {
  [ -n "$uid" ] || return 1
  info=$(LC_ALL=C ls "$1" -- "$2" 2>/dev/null) || return 1
  set -f
  # shellcheck disable=SC2086 # split the ls line into its fields
  set -- $info
  set +f
  case $1 in
    d????????? | d?????????[.@]) ;;
    *) return 1 ;;
  esac
  case $1 in
    ?????w* | ????????w*) return 1 ;;
  esac
  [ "$3" = 0 ] || [ "$3" = "$uid" ]
}

# The physical path of the start folder; the trailing `/` keeps a name that ends in a line feed
# whole through $(...). A folder that cannot be entered leaves no walk.
dir=$(CDPATH='' cd -P -- "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null && pwd -P && printf /) || dir=
dir=${dir%?/}
root=
stopped=
while [ -n "$dir" ]; do
  if ! owned_safe -ldn "$dir"; then
    stopped=1
    break
  fi
  if [ -d "$dir/.sprint" ]; then
    if owned_safe -ldnL "$dir/.sprint"; then
      root=$dir
    else
      stopped=1
    fi
    break
  fi
  [ "$dir" = / ] && break
  dir=${dir%/*}
  [ -n "$dir" ] || dir=/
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
  if [ -n "$stopped" ]; then
    fail "spl was not found on PATH, and the project's own was not used: Sprintloop runs only from folders that you or root own and that neither their group nor others can write"
  fi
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
