#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
PROFILE="${POSER3D_REALWORLD_PROFILE:-core}"
python3 -m tools.realworld_validation.asset_manager fetch --profiles "$PROFILE"
exec python3 -m tools.realworld_validation.runner --profiles "$PROFILE" --execute "$@"
