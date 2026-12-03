#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_ROOT="${HOME}/.gemini/config"
LINK_PATH="${CONFIG_ROOT}/plugins/agy-bridge"

if [ -L "${LINK_PATH}" ]; then
  rm -f "${LINK_PATH}"
fi

node "${SCRIPT_DIR}/setup-agent.mjs" --target agy --remove >/dev/null
echo "Uninstalled agy-bridge plugin from: ${LINK_PATH}"
