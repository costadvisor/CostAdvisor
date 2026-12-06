#!/usr/bin/env bash
# Run the journeys build locally for review (Nov 2026).
#   tools/journeys/run_local.sh
# Backend on :8000 and frontend on :5173 (bound like start.sh, so a browser on
# Windows reaches them through WSL), against the costadvisor_journeys database,
# with the local review sign-in on: /auth/dev-login?email=<persona>@….example
# signs in as a fictional demo persona. Never set LOCAL_DEV_LOGIN elsewhere.
# Ctrl-C stops both.
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/docs/live_build/dbenv.sh" costadvisor_journeys
export DATABASE_URL LOCAL_DEV_LOGIN=1
trap 'kill $BE $FE 2>/dev/null; wait $BE $FE 2>/dev/null' EXIT INT TERM
( cd "$ROOT/backend" && exec ./venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload --reload-dir app ) & BE=$!
( cd "$ROOT/frontend" && exec npx vite --host --port 5173 --strictPort ) & FE=$!
echo "Backend  http://localhost:8000   Frontend http://localhost:5173"
echo "Review page: $ROOT/docs/journeys_2026-11/presentation/index.html"
wait
