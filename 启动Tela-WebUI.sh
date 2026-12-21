#!/usr/bin/env bash
# Linux / macOS launcher. Requires Python 3.10+ and a Tela build for this platform.
set -euo pipefail
cd "$(dirname "$0")"
exec python3 webui/server.py "$@"
