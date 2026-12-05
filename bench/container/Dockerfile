# The agent's image for `spl bench prepare --container` and `spl bench run --container` (S-030,
# docs/bench/container.md). Build it with build.sh: its context is this folder and Sprintloop's
# `npm pack` tarball, nothing else.
#
# Node 22 on Debian bookworm, which brings git. The digest is the image index that Docker Hub
# served for node:22.23.5-bookworm on 2026-12-04 (registry-1.docker.io, library/node).
FROM node:22.23.5-bookworm@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e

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
# --pids-limit. Debian bookworm's package at its exact version: 0.19.0-1 is what var/lib/dpkg/status
# holds in bookworm images that install tini (jenkins/jenkins:2.504.3, amd64, base-files 12.4+deb12u11),
# read through the registry in round 3 of the review of #130.
RUN apt-get update && apt-get install --yes --no-install-recommends tini=0.19.0-1 \
  && rm -rf /var/lib/apt/lists/* && test -x /usr/bin/tini

# The runner passes its own uid with --user; the image's default user is not root either.
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
