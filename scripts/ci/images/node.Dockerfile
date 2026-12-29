# The image most CI jobs run in: Node, the pinned pnpm, and a pnpm store holding every package of pnpm-lock.yaml,
# node-pty already compiled. Built by image.sh, which passes the arguments and gives it only the two pnpm files.
# It holds no source code and no secret, and a job still runs `pnpm install --frozen-lockfile`.
#
# The full image, not slim: python3, make and g++ compile node-pty when the lockfile is ahead of the store.
# An exact version, so the tag (a hash of this file and the lockfile) says what is inside.
FROM node:24.24.0-bookworm
ARG PNPM_VERSION
# pnpm's first run fetches its own binary, so it has to happen here.
RUN corepack enable \
 && corepack install --global "pnpm@$PNPM_VERSION" \
 && pnpm --version \
 && pnpm config set --location=global store-dir /opt/pnpm-store
# Electron's 100 MB binary is left out: only the package jobs need it, and they fetch it themselves.
RUN --mount=type=bind,target=/inputs \
    mkdir /fetch && cd /fetch && cp /inputs/pnpm-lock.yaml /inputs/pnpm-workspace.yaml . \
 && ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm fetch \
 && cd / && rm -rf /fetch /root/.cache/node-gyp
# What `image.sh note` compares with the checkout.
ARG LOCKFILE_HASH
ENV KESTREL_CI_IMAGE_LOCKFILE=$LOCKFILE_HASH
