#!/usr/bin/env bash
# Start a private copy of the app for one build worktree (parallel builders).
#   tools/journeys/wt_dev.sh <worktree path> <n> [db]   n = 1..9 → backend :810n, frontend :520n
#   db defaults to costadvisor_journeys (shared); pass a private copy when a builder writes platform tables.
# Shares the main checkout's node_modules, Python venv, backend/.env and the
# costadvisor_journeys database. Stop with tools/journeys/wt_stop.sh <n>.
set -e
MAIN=/home/alexis/costadvisor
WT="$1"; N="$2"; DB="${3:-costadvisor_journeys}"
[ -d "$WT/frontend" ] || { echo "no worktree at $WT"; exit 1; }
BP=$((8100+N)); FP=$((5200+N))
LOG="$MAIN/docs/journeys_2026-11/consolidation/wt_logs"; mkdir -p "$LOG"
ln -sfn "$MAIN/frontend/node_modules" "$WT/frontend/node_modules"
ln -sfn "$MAIN/backend/.env" "$WT/backend/.env"
[ -e "$WT/tools/shots/node_modules" ] || ln -sfn "$MAIN/tools/shots/node_modules" "$WT/tools/shots/node_modules"
sed -e "s/port: 5173/port: $FP/" -e "s#http://localhost:8000#http://127.0.0.1:$BP#g" "$WT/frontend/vite.config.js" > "$WT/frontend/vite.wt.local.mjs"
source "$MAIN/docs/live_build/dbenv.sh" "$DB"
fuser -k $BP/tcp $FP/tcp >/dev/null 2>&1 || true
( cd "$WT/backend" && DATABASE_URL=$DATABASE_URL LOCAL_DEV_LOGIN=1 exec nohup "$MAIN/backend/venv/bin/uvicorn" app.main:app --host 127.0.0.1 --port $BP --reload --reload-dir app ) </dev/null > "$LOG/be_$N.log" 2>&1 &
( cd "$WT/frontend" && exec nohup npx vite --config vite.wt.local.mjs --host 127.0.0.1 --port $FP --strictPort ) </dev/null > "$LOG/fe_$N.log" 2>&1 &
for i in $(seq 1 60); do curl -sf -m 3 http://127.0.0.1:$BP/health >/dev/null && curl -sf -m 3 -o /dev/null http://127.0.0.1:$FP/ && break; sleep 1; done
echo "backend  http://127.0.0.1:$BP   frontend http://127.0.0.1:$FP   (logs in $LOG)"
