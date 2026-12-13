# The agent's image for `spl bench prepare --container` and `spl bench run --container` (S-030,
# docs/bench/container.md). Build it with build.sh: its context is this folder and Sprintloop's
# `npm pack` tarball, nothing else.
#
# Node 22 on Debian trixie, which brings git 2.47 (1:2.47.3-0+deb13u1 in the image's
# var/lib/dpkg/status, amd64, base-files 13.8+deb13u8). The digest is the image index that Docker
# Hub served for node:22.23.5-trixie on 2026-12-13 (registry-1.docker.io, library/node). S-059
# moved the image from bookworm, whose git 2.39 the oracle hook refuses.
FROM node:22.23.5-trixie@sha256:7c1d7ed634ec5ae8e3f90c04dce4711ea396b275cbb47f6ed235354dc0d84062

# The build fails here, before anything else, on a git older than 2.41, which the oracle hook needs
# while a story is in progress (S-059). The script is bind-mounted for this step only, so it is not
# in the image (BuildKit, Docker's default builder since 23.0).
RUN --mount=type=bind,source=check-git.sh,target=/tmp/check-git.sh sh /tmp/check-git.sh

# Claude Code at the exact version this repository pins in package.json. Changing it changes the
# instrument, so it is a recorded decision.
RUN npm install --global @anthropic-ai/claude-code@2.1.331 && npm cache clean --force

# Sprintloop from the tarball of the checkout that build.sh packed.
COPY sprintloop.tgz /tmp/sprintloop.tgz
RUN npm install --global /tmp/sprintloop.tgz && rm /tmp/sprintloop.tgz && npm cache clean --force

# The governance's hooks call node and spl at these paths (src/bench/container.ts). No Claude
# Code managed folder: the CLI would read it in every story.
RUN test -x /usr/local/bin/node \
  && test -f /usr/local/lib/node_modules/sprintloop/dist/cli.js \
  && test ! -e /etc/claude-code

# tini as PID 1 reaps the processes the agent orphans, which would otherwise count against
# --pids-limit. Debian trixie's package at its exact version: 0.19.0-3+b8 is what var/lib/dpkg/status
# holds in trixie images that install tini (jenkins/jenkins:latest on 2026-12-13, amd64 and arm64,
# base-files 13.8+deb13u8, the node image's own), read through the registry for S-059.
RUN apt-get update && apt-get install --yes --no-install-recommends tini=0.19.0-3+b8 \
  && rm -rf /var/lib/apt/lists/* && test -x /usr/bin/tini

# The runner passes its own uid with --user; the image's default user is not root either.
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
