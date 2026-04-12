#!/usr/bin/env bash

set -u

URL="${1:-http://127.0.0.1:3000/N7LFBtLH}"

echo "Sending one click every 2 seconds to: $URL"
echo "Press Ctrl+C to stop."

while true; do
  ts="$(date +"%Y-%m-%d %H:%M:%S")"
  status="$(curl -s -o /dev/null -w "%{http_code}" "$URL")"
  echo "[$ts] click -> HTTP $status"
  sleep 1
done
