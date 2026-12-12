# Installs the two packages and their commands as npm would: node_modules/.bin links.
# A test may add variant.sh to the pinned tree: MODE=copy installs a copy of each folder and a
# shell script that runs each command instead of links, for a replica without links, and EXTRA
# is a command run after the install.
set -e
MODE=link
EXTRA=
if [ -f variant.sh ]; then . ./variant.sh; fi
place() {
  if [ "$MODE" != copy ]; then ln -s "$1" "$2"
  elif [ -d "$(dirname "$2")/$1" ]; then (cd "$(dirname "$2")" && cp -R "$1" "$(basename "$2")")
  else printf '#!/bin/sh\nexec "$(dirname "$0")/%s" "$@"\n' "$1" > "$2" && chmod 755 "$2"; fi
}
mkdir -p node_modules/runner node_modules/hello/lib node_modules/.bin
printf '%s\n' '#!/bin/sh' 'out="$1"; shift' \
  'exec node --test --test-reporter=junit --test-reporter-destination="$out" "$@"' \
  > node_modules/runner/run.sh
printf '%s\n' '#!/usr/bin/env node' 'import { argv } from "node:process";' \
  'import { greet, shout } from "../../../src/greet.js";' \
  'const [flag, name = ""] = argv.slice(2);' \
  'console.log(flag === "--ping" ? "pong" : flag === "--shout" ? shout(name) : greet(flag));' \
  > node_modules/hello/lib/cli.mjs
printf '{ "name": "hello", "version": "2.0.0", "bin": "lib/cli.mjs" }\n' \
  > node_modules/hello/package.json
chmod 755 node_modules/runner/run.sh node_modules/hello/lib/cli.mjs
place ../runner/run.sh node_modules/.bin/check
place ../hello/lib/cli.mjs node_modules/.bin/hello
place hello node_modules/greeter
if [ -n "$EXTRA" ]; then sh -c "$EXTRA"; fi
