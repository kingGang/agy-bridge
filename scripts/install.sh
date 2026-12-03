#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PLUGINS_ROOT="${HOME}/.gemini/config/plugins"
LINK_PATH="${PLUGINS_ROOT}/agy-bridge"

mkdir -p "${PLUGINS_ROOT}"

if [ -L "${LINK_PATH}" ]; then
  CURRENT_TARGET="$(cd "${LINK_PATH}" 2>/dev/null && pwd || true)"
  if [ "${CURRENT_TARGET}" = "${SOURCE_DIR}" ]; then
    echo "Already linked: ${LINK_PATH} -> ${SOURCE_DIR}"
    exit 0
  fi
  rm -f "${LINK_PATH}"
elif [ -e "${LINK_PATH}" ]; then
  echo "Error: Refusing to overwrite non-symlink path at ${LINK_PATH}. Please remove or rename it manually." >&2
  exit 1
fi

ln -s "${SOURCE_DIR}" "${LINK_PATH}"
echo "Installed symlink: ${LINK_PATH} -> ${SOURCE_DIR}"
