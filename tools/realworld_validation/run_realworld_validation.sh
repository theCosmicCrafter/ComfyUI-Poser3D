#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
PROFILE="${POSER3D_REALWORLD_PROFILE:-core}"
exec python3 -m tools.realworld_validation.runner --profiles "$PROFILE" --execute --fetch "$@"
