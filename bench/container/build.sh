#!/bin/sh
# Builds the agent's image (S-030) with this folder and Sprintloop's `npm pack` tarball as its
# only context. Run it after `npm run build`; it refuses a dist/ older than src/, so a stale build
# never reaches the image: bench/container/build.sh <tag>
set -eu
tag=${1:?usage: build.sh <tag>}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
if [ ! -f "$root/dist/cli.js" ] || [ -n "$(find "$root/src" -newer "$root/dist/cli.js" -print | head -n 1)" ]; then
  echo "build.sh: dist/ is missing or older than src/: run npm run build first" >&2
  exit 1
fi
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
cp -R "$here/." "$context/"
name=$(cd "$root" && npm pack --silent --pack-destination "$context")
mv "$context/$name" "$context/sprintloop.tgz"
docker build --tag "$tag" "$context"
