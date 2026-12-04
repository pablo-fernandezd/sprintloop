#!/bin/sh
# Builds the agent's image (S-030) with this folder and Sprintloop's `npm pack` tarball as its
# only context. Run it after `npm run build`: bench/container/build.sh <tag>
set -eu
tag=${1:?usage: build.sh <tag>}
here=$(cd "$(dirname "$0")" && pwd)
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
cp -R "$here/." "$context/"
name=$(cd "$here/../.." && npm pack --silent --pack-destination "$context")
mv "$context/$name" "$context/sprintloop.tgz"
docker build --tag "$tag" "$context"
