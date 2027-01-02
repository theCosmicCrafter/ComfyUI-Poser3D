#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 -m tools.realworld_validation.runner --profiles "${1:-core}"
python3 -m tools.realworld_validation.repair_loop --profiles "${1:-core}"
