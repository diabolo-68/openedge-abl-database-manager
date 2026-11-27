# Development container for DataDigger Reloaded.
# OE_IMAGE must be an image that contains an OpenEdge installation in $DLC with a
# development (4GL Development System / compiler) licence, e.g. your company's
# OpenEdge dev image. The default is only a placeholder.
ARG OE_IMAGE=progressofficial/oe_compiler:12.8.9
FROM ${OE_IMAGE}

USER root
ENV DLC=/usr/dlc
RUN (command -v apt-get >/dev/null && apt-get update && apt-get install -y --no-install-recommends curl ca-certificates git xvfb libgtk-3-0 libnss3 libxss1 libasound2 libgbm1 && rm -rf /var/lib/apt/lists/*) || true
# Node.js 20 LTS for building and testing the extension
RUN curl -fsSL https://nodejs.org/dist/v20.18.1/node-v20.18.1-linux-x64.tar.xz | tar -xJ -C /usr/local --strip-components=1
