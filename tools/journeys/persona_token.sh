#!/usr/bin/env bash
# Print a local session token for a fictional persona (for screenshots):
#   tools/journeys/persona_token.sh maria.demo@aquaverde.example
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/docs/live_build/dbenv.sh" costadvisor_journeys
cd "$ROOT/backend" && DATABASE_URL=$DATABASE_URL ./venv/bin/python ../tools/shots/session_cookie.py "$1" 2>/dev/null
