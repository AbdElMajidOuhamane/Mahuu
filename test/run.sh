#!/bin/sh
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if ! command -v ff >/dev/null 2>&1; then
  printf 'test/run.sh: ff not found on PATH\n' >&2
  exit 1
fi

failures=0
for f in "$SCRIPT_DIR"/*.test.js; do
  name="$(basename "$f")"
  if out="$(ff "$f" --allow-all --wall-timeout=15000 2>&1)"; then
    printf '%s\n' "$out"
    if printf '%s\n' "$out" | grep -q '^FAIL:'; then
      failures=$((failures + 1))
    fi
  else
    printf '%s\n' "$out"
    printf 'FAIL: %s exited non-zero\n' "$name"
    failures=$((failures + 1))
  fi
done

if [ "$failures" -gt 0 ]; then
  printf '%d suite(s) failed\n' "$failures"
  exit 1
fi

printf 'all tests passed\n'
