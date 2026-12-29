# The image the browser tests run in: Playwright's own, with Chromium and its libraries, plus the pinned pnpm and a
# pnpm store holding every package of pnpm-lock.yaml. Built by image.sh, like node.Dockerfile.
#
# The version is playwright-core's in server/package.json: another one looks for a Chromium that is not here
# (images.test.mjs holds the two together).
FROM mcr.microsoft.com/playwright:v1.65.2-noble
ARG PNPM_VERSION
# This image's Node has no Corepack. pnpm's first run fetches its own binary, so it has to happen here.
RUN npm install --global "pnpm@$PNPM_VERSION" \
 && pnpm --version \
 && pnpm config set --location=global store-dir /opt/pnpm-store
# The browser checks use no native module, and there is no compiler here.
RUN --mount=type=bind,target=/inputs \
    mkdir /fetch && cd /fetch && cp /inputs/pnpm-lock.yaml /inputs/pnpm-workspace.yaml . \
 && pnpm fetch --ignore-scripts \
 && cd / && rm -rf /fetch /root/.npm
# What `image.sh note` compares with the checkout.
ARG LOCKFILE_HASH
ENV KESTREL_CI_IMAGE_LOCKFILE=$LOCKFILE_HASH
