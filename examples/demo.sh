#!/usr/bin/env bash
# Walks through the API with curl: create, idempotent retry, conditional GET, lifecycle commands,
# optimistic concurrency, business-rule errors, filtering and lookups.
#
#   docker compose up -d --build --wait   # or: npm run dev
#   ./examples/demo.sh                    # BASE_URL=http://localhost:3000 by default
#
# Requires curl and jq. Safe to run repeatedly.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
command -v jq >/dev/null || { echo "This demo needs jq (https://jqlang.org/download/)." >&2; exit 1; }

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
# request METHOD PATH [curl args...]: prints status + selected headers, keeps the body in $BODY.
request() {
  local method=$1 path=$2; shift 2
  local headers; headers=$(mktemp)
  BODY=$(curl -sS -X "$method" "$BASE_URL$path" -D "$headers" "$@")
  STATUS=$(head -1 "$headers" | cut -d' ' -f2)
  echo "$method $path -> $STATUS"
  grep -iE '^(etag|location|idempotent-replayed|link|retry-after):' "$headers" | sed 's/^/  /' || true
  rm -f "$headers"
}
json() { printf '%s' "$BODY" | jq "$@"; }

# Returns the id of a competitor, creating it if needed.
competitor() {
  local sport=$1 name=$2
  request POST /v1/competitors -H 'content-type: application/json' \
    -d "{\"sport\":\"$sport\",\"name\":\"$name\"}" >/dev/null
  if [ "$STATUS" = 201 ]; then json -r .id; return; fi
  request GET "/v1/competitors?sport=$sport&limit=100" >/dev/null
  json -r --arg n "$name" '.data[] | select(.name | ascii_downcase == ($n | ascii_downcase)) | .id'
}

step 'Readiness and reference data'
request GET /health/ready && json -c .
request GET /v1/sports && json -c '.data[]'

step 'Competitors (created once, looked up on later runs)'
SALZBURG=$(competitor football Salzburg)
STURM=$(competitor football Sturm)
KAC=$(competitor ice_hockey KAC)
CAPITALS=$(competitor ice_hockey Capitals)
echo "Salzburg=$SALZBURG Sturm=$STURM KAC=$KAC Capitals=$CAPITALS"

step 'Create the example event from the brief, with an Idempotency-Key'
EXAMPLE="{\"sport\":\"football\",\"homeCompetitorId\":\"$SALZBURG\",\"awayCompetitorId\":\"$STURM\",
  \"startsAt\":\"2025-07-18T18:30:00+02:00\",\"externalRefs\":[{\"provider\":\"demo-feed\",\"externalId\":\"m-1001\"}],
  \"metadata\":{\"round\":1}}"
request POST /v1/events -H 'content-type: application/json' -H 'idempotency-key: demo-salzburg-sturm' -d "$EXAMPLE"
json '{id, status, startsAt, home: .home.name, away: .away.name, version}'
EXAMPLE_ID=$(json -r .id)

step 'Retry the same request: replayed, not duplicated'
request POST /v1/events -H 'content-type: application/json' -H 'idempotency-key: demo-salzburg-sturm' -d "$EXAMPLE"
json -c '{id}'

step 'Conditional GET: 304 when the cached copy is current'
request GET "/v1/events/$EXAMPLE_ID" -H 'if-none-match: "1"'

step 'Look the event up by the upstream provider id'
request GET /v1/events/by-external-ref/demo-feed/m-1001 && json -c '{id, status}'

step 'Lifecycle on a fresh fixture: start, stale write, finish'
KICKOFF=$(date -u -v+"$((RANDOM % 900 + 30))"d +%Y-%m-%dT19:00:00Z 2>/dev/null \
  || date -u -d "+$((RANDOM % 900 + 30)) days" +%Y-%m-%dT19:00:00Z)
request POST /v1/events -H 'content-type: application/json' \
  -d "{\"sport\":\"football\",\"homeCompetitorId\":\"$STURM\",\"awayCompetitorId\":\"$SALZBURG\",\"startsAt\":\"$KICKOFF\"}"
MATCH=$(json -r .id)
request POST "/v1/events/$MATCH/transitions" -H 'content-type: application/json' -H 'if-match: "1"' \
  -d '{"action":"start"}'
json -c '{status, version, startedAt}'
echo '-- a second client still holding version 1 tries to cancel:'
request POST "/v1/events/$MATCH/transitions" -H 'content-type: application/json' -H 'if-match: "1"' \
  -d '{"action":"cancel","reason":"Stale client"}'
json -c '{status, code, detail, currentVersion}'
request POST "/v1/events/$MATCH/transitions" -H 'content-type: application/json' -H 'if-match: "2"' \
  -d '{"action":"finish","result":{"home":2,"away":1}}'
json -c '{status, result, version}'

step 'Business rules: ice hockey cannot end in a draw'
request POST /v1/events -H 'content-type: application/json' \
  -d "{\"sport\":\"ice_hockey\",\"homeCompetitorId\":\"$KAC\",\"awayCompetitorId\":\"$CAPITALS\",\"startsAt\":\"$KICKOFF\"}"
GAME=$(json -r .id)
request POST "/v1/events/$GAME/transitions" -H 'content-type: application/json' -H 'if-match: "1"' -d '{"action":"start"}'
request POST "/v1/events/$GAME/transitions" -H 'content-type: application/json' -H 'if-match: "2"' \
  -d '{"action":"finish","result":{"home":3,"away":3}}'
json -c '{status, code, detail}'

step 'Validation: every problem reported at once'
request POST /v1/events -H 'content-type: application/json' \
  -d '{"sport":"cricket","homeCompetitorId":"x","awayCompetitorId":"y","startsAt":"2025-07-18 18:30"}'
json -c '.errors[]'

step 'Collections: filtered, keyset-paginated (follow Link: rel="next")'
request GET '/v1/events?sport=football&status=finished,live&order=desc&limit=2'
json -c '{count: (.data | length), nextCursor: .page.nextCursor}'

echo
echo "Done. Swagger UI: $BASE_URL/docs"
