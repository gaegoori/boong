#!/bin/bash
cd "$(dirname "$0")/dashboard" || exit 1
if curl -fsS --max-time 1 http://127.0.0.1:8766/state 2>/dev/null | grep -q '"maps"'; then
  open http://127.0.0.1:8766/
else
  exec python3 server.py --open
fi
