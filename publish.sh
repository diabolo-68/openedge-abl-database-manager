#!/usr/bin/env bash
# publish.sh — Linux wrapper around publish.js, which has the logic and the options (see --help)
exec node "$(dirname "$(readlink -f "$0")")/publish.js" "$@"
