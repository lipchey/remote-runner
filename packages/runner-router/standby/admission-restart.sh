#!/usr/bin/env bash
set -euo pipefail

: "${ROUTER_URL:?Missing ROUTER_URL}" "${RUNNER_UNIT:?Missing RUNNER_UNIT}"
STATE_FILE=${STATE_FILE:-/var/lib/runner-admission/applied}

applied=$(curl -fsS --max-time 5 "$ROUTER_URL/admission" | jq -r .applied) || exit 0
[[ $applied == on || $applied == off ]] || exit 0

record() {
  printf '%s\n' "$applied" > "$STATE_FILE.tmp"
  mv -f "$STATE_FILE.tmp" "$STATE_FILE"
}

if [[ ! -f $STATE_FILE ]]; then
  record
  exit 0
fi
previous=$(< "$STATE_FILE")
[[ $applied != "$previous" ]] || exit 0

# Restarting would kill a running job; an unknown pgrep result is treated as busy.
busy=0
pgrep -x Runner.Worker > /dev/null || busy=$?
[[ $busy -eq 1 ]] || exit 0

systemctl restart "$RUNNER_UNIT"
record
printf 'admission %s -> %s: restarted %s\n' "$previous" "$applied" "$RUNNER_UNIT"
