#!/bin/sh
# S-046: runs the head's install scripts, build and tests where they cannot reach the network, sudo,
# Docker or the runner's own files, and where no process they start outlives the run. Run as root
# (`sudo -n`) by the spl-locked-tests job, from the base checkout:
#   isolate-locked-tests.sh <uid> <gid> <head> <base> <report-dir> <path> <home>
# The report is written to <report-dir>/report.json. Exits with Vitest's status.
set -eu
if [ "${1-}" != --inside ]; then
  if [ "$(id -u)" != 0 ]; then
    echo "::error title=spl-locked-tests::isolate-locked-tests.sh must run as root (sudo -n)." >&2
    exit 1
  fi
  [ "$#" -eq 7 ] || { echo "usage: $0 <uid> <gid> <head> <base> <report-dir> <path> <home>" >&2; exit 2; }
  for d in "$3" "$4" "$5"; do [ -d "$d" ] && [ ! -L "$d" ] || { echo "not a folder: $d" >&2; exit 2; }; done
  # A new PID namespace whose first process is the shell below: when it ends, the kernel kills
  # every process left in the namespace (--kill-child also ends it if this script is killed).
  exec unshare --net --pid --mount --fork --kill-child --mount-proc --propagation=private \
    sh "$0" --inside "$@"
fi
shift
uid=$1 gid=$2 head=$3 base=$4 out=$5 path=$6 home=$7
# Loopback only: local test servers work, every other address fails.
ip link set lo up
ro() { [ -e "$1" ] || return 0; mount --bind "$1" "$1" && mount -o remount,bind,ro "$1" "$1"; }
# The Docker socket gives root; the runner's actions and temp folder hold the steps that upload
# the report; the base holds the runner and config the tests are judged with.
for sock in /var/run/docker.sock /run/docker.sock; do
  [ -S "$sock" ] && mount --bind /dev/null "$sock"
done
# The runner's work folder holds _actions and _temp: <work>/<repo>/<repo>/head.
work=$(dirname "$(dirname "$(dirname "$head")")")
for d in "$work/_actions" "$work/_temp" /home/runner/runners /opt/actionarchivecache "$base"; do
  ro "$d"
done
# A private /tmp: nothing the head leaves there outlives the run.
mount -t tmpfs tmpfs /tmp
# The report folder stays writable, even when it is below a folder made read-only above.
mount --bind "$out" "$out" && mount -o remount,bind,rw "$out" "$out"
cd "$head"
exec setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs \
  --inh-caps=-all --bounding-set=-all -- \
  env -i PATH="$path" HOME="$home" CI=true SPL_RUNNER_BASE="$base" SPL_OUT="$out" sh -c '
    npm rebuild --foreground-scripts --no-audit --no-fund
    npm run build --if-present
    status=0
    "$SPL_RUNNER_BASE/node_modules/.bin/vitest" run --configLoader runner \
      --config "$SPL_RUNNER_BASE/action/vitest-locked.config.mjs" \
      --reporter=default --reporter=json --outputFile.json="$SPL_OUT/report.json" || status=$?
    exit "$status"'
