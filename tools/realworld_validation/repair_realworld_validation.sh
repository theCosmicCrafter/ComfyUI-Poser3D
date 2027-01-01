#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
PROFILE="${POSER3D_REALWORLD_PROFILE:-core}"
ITERATIONS="${POSER3D_REALWORLD_REPAIR_ITERATIONS:-3}"
cmd=(python3 -m tools.realworld_validation.repair_loop --profiles "$PROFILE" --execute --fetch --max-iterations "$ITERATIONS")
if [[ -n "${POSER3D_REALWORLD_REPAIR_COMMAND:-}" ]]; then
  cmd+=(--repair-command "$POSER3D_REALWORLD_REPAIR_COMMAND")
fi
if [[ "${POSER3D_REALWORLD_ALLOW_ENV_REPAIR:-0}" == "1" ]]; then
  cmd+=(--allow-environment-repair)
fi
exec "${cmd[@]}" "$@"
