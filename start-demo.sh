#!/usr/bin/env bash
# MicroVote XRPL TESTNET demo: one command.
#   ./start-demo.sh              # local: http://localhost:4173
#   TUNNEL=1 ./start-demo.sh     # also a temporary public https URL (Cloudflare quick tunnel, no account)
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
PORT="${PORT:-4173}"

[ -d server/node_modules ] || (cd server && npm install)
[ -d mobile/node_modules ] || (cd mobile && npm install)

# Testnet accounts, 3 polls, 4 demo voters and a few ballots (first run only; idempotent).
[ -f server/demo-state/testnet.json ] || (cd server && npx tsx scripts/seed-demo.ts)

# Expo web build of the app in DEMO mode, served by the demo server at /.
(cd mobile && rm -rf dist && EXPO_PUBLIC_DEMO=1 EXPO_PUBLIC_API_URL=/api npx expo export --platform web >/dev/null)

if [ "${TUNNEL:-0}" = "1" ]; then
  CF="$ROOT/.tools/cloudflared"
  if [ ! -x "$CF" ]; then
    mkdir -p "$ROOT/.tools"
    curl -sL -o "$CF" https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
    chmod +x "$CF"
  fi
  "$CF" tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" > "$ROOT/.tools/tunnel.log" 2>&1 &
  TUNNEL_PID=$!
  trap 'kill $TUNNEL_PID 2>/dev/null || true' EXIT
  for _ in $(seq 1 30); do
    URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$ROOT/.tools/tunnel.log" | head -1 || true)
    [ -n "$URL" ] && break
    sleep 1
  done
  echo "Public URL (temporary): ${URL:-see .tools/tunnel.log}"
fi

echo "Local: http://localhost:$PORT"
cd server && PORT="$PORT" exec npx tsx src/demo.ts
