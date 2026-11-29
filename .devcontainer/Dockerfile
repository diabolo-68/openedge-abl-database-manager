# Development container for OpenEdge ABL - Database Manager.
# OE_IMAGE must be an image that contains an OpenEdge installation in $DLC with a
# development (4GL Development System / compiler) licence, e.g. your company's
# OpenEdge dev image. The default is only a placeholder.
ARG OE_IMAGE=progressofficial/oe_compiler:12.8.9
FROM ${OE_IMAGE}

USER root
ENV DLC=/usr/dlc
# git, Xvfb and the Electron libraries for the e2e tests (VS Code); same list as the CI
RUN if command -v apt-get >/dev/null; then \
      apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        curl ca-certificates git xz-utils xvfb xauth libgtk-3-0 libnss3 libxss1 libasound2 libgbm1 libxkbfile1 libsecret-1-0 \
      && rm -rf /var/lib/apt/lists/*; \
    elif command -v dnf >/dev/null || command -v microdnf >/dev/null; then \
      PM=$(command -v dnf || command -v microdnf); \
      $PM install -y curl ca-certificates git xz xorg-x11-server-Xvfb xorg-x11-xauth gtk3 nss libXScrnSaver alsa-lib mesa-libgbm libxkbfile libsecret \
      && $PM clean all; \
    fi
# Node.js 20 LTS for building and testing the extension
RUN curl -fsSL https://nodejs.org/dist/v20.18.1/node-v20.18.1-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1
