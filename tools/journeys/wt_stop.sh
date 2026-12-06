#!/usr/bin/env bash
# Stop a builder's private app copy: tools/journeys/wt_stop.sh <n>
N="$1"; fuser -k $((8100+N))/tcp $((5200+N))/tcp >/dev/null 2>&1; echo "stopped $N"
