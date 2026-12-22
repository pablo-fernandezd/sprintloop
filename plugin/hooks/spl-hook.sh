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
# owned by the current user or root and not writable by others, nor by its group unless that is the
# user's private group; at the first that is not, the walk stops, spl comes from PATH (3) and one
# line on stderr says so. Only those folders are checked: not what is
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
# The group that private_group last accepted, so that a walk looks it up once. A group that it does
# not accept ends the walk.
private_gid=none

nl='
'

# number <text>: a decimal number as getent prints one, with no leading zero.
number() {
  case $1 in
    '' | *[!0-9]* | 0?*) return 1 ;;
  esac
}

# private_group <gid> <user>: the group is the user's private one. Its name is the user's or its id
# is the user's id, and the system's databases list nobody else in it: no other member in any entry
# with that id, no other user whose primary group it is. A lookup that fails, a line without its
# numbers, a group with no entry and a user list without the user (so not a full one) all mean no.
# So does an error that getent reports with exit 0, because its list is then not a full one: `2>&1`
# puts the error among the lines, where it has no numbers, or leaves an empty line when it ends up
# on another entry's line. The `.` after each list keeps an empty line at the list's end, which
# $(...) would strip. Runs in a subshell, which keeps IFS and `set -f` to itself.
private_group() (
  gid=$1
  user=$2
  entry=$(getent group "$gid" 2>&1 && echo .) || exit 1
  groups=$(getent group 2>&1 && echo .) || exit 1
  users=$(getent passwd 2>&1 && echo .) || exit 1
  case $entry$groups$users in
    *"$nl$nl"*) exit 1 ;;
  esac
  set -f
  named=
  IFS=$nl
  for line in ${entry%.}$nl${groups%.}; do
    IFS=:
    # shellcheck disable=SC2086 # name:password:gid:member,member
    set -- $line
    number "$3" || exit 1
    [ "$3" = "$gid" ] || continue
    if [ "$1" = "$user" ] || [ "$gid" = "$uid" ]; then named=1; fi
    IFS=,
    for member in $4; do
      [ "$member" = "$user" ] || exit 1
    done
  done
  listed=
  IFS=$nl
  for line in ${users%.}; do
    IFS=:
    # shellcheck disable=SC2086 # name:password:uid:gid:...
    set -- $line
    number "$3" && number "$4" || exit 1
    if [ "$1" = "$user" ] && [ "$3" = "$uid" ]; then
      listed=1
    elif [ "$4" = "$gid" ]; then
      exit 1
    fi
  done
  [ -n "$named" ] && [ -n "$listed" ]
)

# owned_safe <ls -ld option> <path>: the path is a folder owned by the current user or root that
# neither others nor its group can write, or its group is the user's private one. If not, `why`
# says why and `fix` is set when taking the write permission away helps. `ls -ldn` (numeric owner
# and group) is POSIX, unlike `stat`, whose options differ between GNU and BSD. The mode string's
# 6th and 9th characters are group-write and other-write; a sticky folder that others can write
# (/tmp) fails on purpose. A mode with any mark but `.` (security context) or `@` (extended
# attributes) after it, such as `+` for an access control list, fails too.
owned_safe() {
  why=
  fix=
  if [ -z "$uid" ]; then
    why='could not be checked (id is missing from PATH or failed)'
    return 1
  fi
  info=$(LC_ALL=C ls "$1" -- "$2" 2>/dev/null) || info=
  set -f
  # shellcheck disable=SC2086 # split the ls line into its fields
  set -- $info
  set +f
  case $1 in
    d?????????*) ;;
    *)
      why='could not be checked (ls is missing from PATH or failed)'
      return 1
      ;;
  esac
  [ "$3" = 0 ] || [ "$3" = "$uid" ] || why='is owned by another user'
  case $1 in
    d????????? | d?????????[.@]) ;;
    *) why="${why:+$why and }has a mode that ls marks, as for an access control list" ;;
  esac
  case $1 in
    ????????w*) fix=1 ;;
    ?????w*)
      if [ -n "$why" ]; then
        fix=1
      elif [ "$4" = "$private_gid" ]; then
        :
      elif ! user=$(id -un 2>/dev/null) || [ -z "$user" ]; then
        why='could not be checked (id is missing from PATH or failed)'
        fix=1
        return 1
      elif private_group "$4" "$user"; then
        private_gid=$4
      else
        fix=1
      fi
      ;;
  esac
  [ -z "$fix" ] || why="${why:+$why and }is writable by its group or others"
  [ -z "$why" ]
}

# plain <text> <other text>: the text, or the other one when the text holds a character that could
# act on a terminal.
plain() {
  case $1 in
    *[!A-Za-z0-9._/+@,:~=%\ -]*) printf '%s' "$2" ;;
    *) printf '%s' "$1" ;;
  esac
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
else
  spl=$(command -v spl 2>/dev/null) || spl=
  if [ -n "$stopped" ]; then
    because="$(plain "$stopped" 'a folder on the way to .sprint/') $why"
    [ -z "$fix" ] || because="$because; run chmod -R g-w,o-w <project>"
    [ -n "$spl" ] ||
      fail "spl was not found on PATH, and the project's own was not used because $because; an spl from PATH would not take it as the launch project"
    printf "Sprintloop %s hook: running %s from PATH, not the project's own, because %s\n" \
      "$event" "$(plain "$spl" spl)" "$because" >&2
  fi
  [ -n "$spl" ] ||
    fail "spl was not found (install sprintloop as a devDependency or put spl on PATH)"
  set -- "$spl"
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
