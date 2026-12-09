#!/usr/bin/env bash
# Task REC — runs every test suite of the app (all nodes) on the current src/.
#
#   tests/run-all.sh [OUT]        (OUT defaults to /tmp/tr-runall)
#
# 1. builds the combined app once (OUT/build/task-rec.html; the data suites test this file);
# 2. the fast browser suites, in parallel: tests/data/*.test.js, tests/ui/*.test.js, tests/pack/pack.test.js,
#    tests/*/demo.test.mjs, tests/vault/paths.test.mjs, tests/vault/free.test.mjs, tests/media/media.test.mjs;
# 3. the real-engine suites, one by one: desk, run, guide, vault (engine.test.mjs) and media/desktop.test.mjs;
# 4. the engine's own suites: (cd engine && node test/run-all.mjs);
# 5. tests/e2e/*.test.mjs, one by one, when that folder exists.
# Not run: tests/desk/install.test.mjs (it installs packages from the network).
#
# Each suite gets its own work folder (OUT/work/<suite>/: builds, screenshots, temp files), its own log
# (OUT/logs/<suite>.log) and at most 900 s. OUT/summary.txt gets one line per suite, "<suite> rc=<N> <secs>s",
# then "TOTAL failed=<N>" and "DONE". Exit code: 0 when every suite passed, 1 otherwise.
set -u
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-/tmp/tr-runall}"
LIMIT=900
mkdir -p "$OUT/logs" "$OUT/work" "$OUT/build"
OUT="$(cd "$OUT" && pwd)"
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"
cd "$APP" || exit 2

echo "Task REC — all suites  ($(date '+%Y-%m-%d %H:%M:%S'))  logs: $OUT/logs"

# One combined build for the suites that do not build by themselves (tests/data/* read TR_HTML).
if ! python3 build.py --out "$OUT/build/task-rec.html" > "$OUT/logs/build.log" 2>&1; then
  echo "build.py rc=1 0s" >> "$SUMMARY"; cat "$OUT/logs/build.log"
  echo "TOTAL failed=1" >> "$SUMMARY"; echo DONE >> "$SUMMARY"; exit 1
fi
echo "build.py rc=0 0s" >> "$SUMMARY"
export TR_HTML="$OUT/build/task-rec.html"

# run <suite> [dir] [label]: runs `node <suite>` (from dir, default the app folder) with its own work folder.
run() {
  local suite="$1" dir="${2:-$APP}" label="${3:-$1}" name work start rc
  name="$(echo "$label" | sed 's#^\./##; s#[/ ]#_#g')"
  work="$OUT/work/${name%.*}"
  mkdir -p "$work"
  start=$(date +%s)
  ( cd "$dir" && env TR_UI_OUT="$work/ui" TR_DESK_OUT="$work/desk" TR_RUN_OUT="$work/run" TR_GUIDE_OUT="$work/guide" \
      TR_VAULT_OUT="$work/vault" TR_MEDIA_OUT="$work/media" TR_SHOTS_DIR="$work/shots" \
      timeout -k 15 "$LIMIT" node "$suite" ) > "$OUT/logs/$name.log" 2>&1
  rc=$?
  echo "$label rc=$rc $(( $(date +%s) - start ))s" >> "$SUMMARY"
  printf '  %-34s %s (%ss)\n' "$label" "$([ $rc -eq 0 ] && echo ok || echo "FAIL rc=$rc")" "$(( $(date +%s) - start ))"
  return $rc
}

echo "— browser suites (parallel)"
FAST=()
for f in tests/data/*.test.js tests/ui/*.test.js tests/pack/pack.test.js tests/*/demo.test.mjs tests/vault/paths.test.mjs tests/vault/free.test.mjs tests/media/media.test.mjs; do
  [ -f "$f" ] && FAST+=("$f")
done
for f in "${FAST[@]}"; do run "$f" & done
wait

echo "— real-engine suites (one by one)"
for f in tests/desk/engine.test.mjs tests/run/engine.test.mjs tests/guide/engine.test.mjs tests/vault/engine.test.mjs tests/media/desktop.test.mjs; do
  [ -f "$f" ] && run "$f"
done

echo "— engine suites"
run test/run-all.mjs "$APP/engine" engine/test/run-all.mjs

if compgen -G "tests/e2e/*.test.mjs" > /dev/null; then
  echo "— end-to-end suites"
  for f in tests/e2e/*.test.mjs; do run "$f"; done
fi

FAILED=$(grep -c ' rc=[1-9]' "$SUMMARY")
echo "TOTAL failed=$FAILED" >> "$SUMMARY"
echo DONE >> "$SUMMARY"
echo "$([ "$FAILED" -eq 0 ] && echo 'All suites passed.' || echo "$FAILED suite(s) failed:")"
grep ' rc=[1-9]' "$SUMMARY" | sed 's/^/  /'
[ "$FAILED" -eq 0 ]
