#!/usr/bin/env bash
set -uo pipefail

description=$1
shift

if [ "${VERBOSE:-0}" = "1" ]; then
  echo "  -> $*"
  exec "$@"
fi

output=$(mktemp)
trap 'rm -f "$output"' EXIT
if "$@" >"$output" 2>&1; then
  printf '  \033[0;32m✓\033[0m %s\n' "$description"
else
  status=$?
  printf '  \033[0;31m✗\033[0m %s\n' "$description"
  printf '\033[0;31mCommand failed: %s\033[0m\n' "$*"
  cat "$output"
  exit "$status"
fi
