#!/usr/bin/env bash
set -euo pipefail

LINK_PATH="${HOME}/.gemini/config/plugins/agy-bridge"

if [ ! -e "${LINK_PATH}" ] && [ ! -L "${LINK_PATH}" ]; then
  echo "Not installed: ${LINK_PATH} does not exist."
  exit 0
fi

if [ ! -L "${LINK_PATH}" ]; then
  echo "Error: Refusing to remove non-symlink path: ${LINK_PATH}" >&2
  exit 1
fi

rm -f "${LINK_PATH}"
echo "Removed symlink: ${LINK_PATH}"
