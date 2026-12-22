#!/bin/sh
# Sprintloop hook launcher: finds `spl` for the project and runs `spl hook <event>`.
# Usage: spl-hook.sh pre-tool-use | post-tool-use | stop | session-end   (hook JSON on stdin)
#
# Where `spl` comes from, walking up from $CLAUDE_PROJECT_DIR (else the working directory) to
# the nearest folder that holds .sprint/:
#   1. node_modules/.bin/spl there (sprintloop as a devDependency);
#   2. node dist/cli.js there, when that package.json is named "sprintloop" (Sprintloop itself);
#   3. spl on PATH.
# The walk starts from the folder's physical path (`pwd -P`, so no link is on the way). Each
# folder it visits, the found folder and its .sprint/ (through a link, the link's target) must be
# owned by the current user or root and not writable by its group or others; at the first that
# is not, the walk stops and spl comes from PATH (3). Only those folders are checked: not what is
# below the found folder (node_modules/, node_modules/.bin/, the spl file or its link target,
# dist/, package.json, the files in .sprint/), not the folders above it, and not the parents of a
# .sprint link's target. PATH keeps only its absolute entries, so no program is started from the
# working directory.
# The project's own spl (1, 2) gets the root it was found in as SPRINTLOOP_PROJECT_ROOT, the only
# project the hooks treat as the launch project; spl from PATH (3) runs without that variable.
# Fail closed: if no spl is found, or spl ends with anything but 0 or 2 (no Node, a crash, a
# signal), the reason goes to stderr and the launcher exits 2, which denies the tool call, blocks
# after it, or blocks the stop.

event=$1
unset SPRINTLOOP_PROJECT_ROOT

fail() {
  printf 'Sprintloop %s hook failed closed: %s\n' "$event" "$1" >&2
  exit 2
}

case $event in
  pre-tool-use | post-tool-use | stop | session-end) ;;
  *) fail "unknown event '$event'" ;;
esac

# Keep only PATH's absolute entries: an empty or relative one names the working directory.
# The `/*` case drops empty and relative entries; `set -f` keeps a `*` in an entry literal.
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
    stopped=$dir
    break
  fi
  if [ -d "$dir/.sprint" ]; then
    if owned_safe -ldnL "$dir/.sprint"; then
      root=$dir
    else
      stopped=$dir/.sprint
    fi
    break
  fi
  [ "$dir" = / ] && break
  dir=${dir%/*}
  [ -n "$dir" ] || dir=/
done

if [ -n "$root" ] && [ -x "$root/node_modules/.bin/spl" ]; then
  set -- "$root/node_modules/.bin/spl"
  export SPRINTLOOP_PROJECT_ROOT="$root"
elif [ -n "$root" ] && [ -f "$root/dist/cli.js" ] && [ -f "$root/package.json" ] &&
  node -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
process.exit(p !== null && p.name === "sprintloop" ? 0 : 1)' -- "$root/package.json" 2>/dev/null; then
  set -- node -- "$root/dist/cli.js"
  export SPRINTLOOP_PROJECT_ROOT="$root"
elif command -v spl >/dev/null 2>&1; then
  set -- spl
else
  if [ -n "$stopped" ]; then
    # Name the folder only when it holds no character that could act on a terminal.
    case $stopped in
      *[!A-Za-z0-9._/+@,:~=%\ -]*) stopped='a folder on the way to .sprint/' ;;
    esac
    fail "spl was not found on PATH, and the project's own was not used because $stopped is owned by another user or writable by its group or others; run chmod -R g-w,o-w on the project; an spl from PATH would not take it as the launch project, and no spl reads a project another user owns"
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
