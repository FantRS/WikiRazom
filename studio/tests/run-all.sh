#!/bin/bash
# Усі автотести: збірка + ESLint + сервер (node:test) + e2e у Chromium із покриттям коду + повтор основних e2e на стисненій збірці.
# Потрібен глобально встановлений Playwright (npm i -g playwright) і ESLint (npm i -g eslint); NODE_PATH налаштовується тут.
# Бенчмарк і заміри швидкодії — окремо: bash tests/run-perf.sh (шум CI не валить основний набір).
# Змінні: COV_MIN — поріг покриття, % (типово 75); SKIP_COV=1 — без покриття; LOGS — тека для журналів (типово тимчасова).
T="$(cd "$(dirname "$0")" && pwd)"
ROOT="$T/.."; [ -f "$ROOT/server/package.json" ] && ROOT="$ROOT/server"
export NODE_PATH="${NODE_PATH:-$(npm root -g)}"
LOGS="${LOGS:-$(mktemp -d)}"; COV="$LOGS/cov"; rm -rf "$COV"; mkdir -p "$COV"
COV_MIN="${COV_MIN:-75}"
fail=0
# клієнт збирається з вихідників (у робочій теці — build.js поруч, в архіві — client/build.js)
BUILD=""; for B in "$T/../build.js" "$T/../client/build.js"; do [ -f "$B" ] && { BUILD="$B"; break; }; done
run_e2e(){ # назва, файл
  local t="$1" f="$2"
  echo "== $t"
  if [ -z "$SKIP_COV" ]; then COV_OUT="$COV" COV_SUITE="${t%%-*}" NODE_OPTIONS="-r $T/coverage/cov-preload.js" node "$f" > "$LOGS/$t.log" 2>&1; else node "$f" > "$LOGS/$t.log" 2>&1; fi
  local rc=$?
  [ $rc -ne 0 ] && { fail=1; echo "   ✗ код виходу $rc"; grep -E "✗|Error|errors \[" "$LOGS/$t.log" | head -8; }
  echo "   ✓ $(grep -c '^✓' "$LOGS/$t.log") перевірок"
}
echo "== збірка (без стискання — для покриття)"; node "$BUILD" --no-minify > "$LOGS/build.log" 2>&1 || { fail=1; cat "$LOGS/build.log"; }
echo "== перевірки збірки й карти аудиту (node:test)"; (node --test "$T/build.test.js" "$T/audit-map.test.js" 2>&1 | grep -E "^# (pass|fail)"; exit ${PIPESTATUS[0]}) || fail=1
echo "== ESLint"; node "$T/lint.js" > "$LOGS/lint.log" 2>&1 || { fail=1; grep "✗" "$LOGS/lint.log" | head -10; }; tail -1 "$LOGS/lint.log"
echo "== сервер (node:test)"; (cd "$ROOT" && node --test tests/*.test.js 2>&1 | grep -E "^# (pass|fail)"; exit ${PIPESTATUS[0]}) || fail=1
for t in server-e2e claude-e2e claude-live-e2e ui-e2e polish-e2e a11y-e2e import-e2e queue-e2e features-e2e perf-e2e fuzz-e2e docs-e2e; do run_e2e "$t" "$T/e2e/$t.js"; done
# регресії з аудиту (по одному файлу на пакет змін)
for f in "$T"/e2e/regress-*.js; do [ -f "$f" ] && run_e2e "$(basename "$f" .js)" "$f"; done
if [ -z "$SKIP_COV" ]; then
  echo "== покриття клієнта (поріг $COV_MIN%)"
  node "$T/coverage/cov-report.js" "$COV" --quiet --min="$COV_MIN" \
    --require=runAssistant,insertAIGraph,saveVersion,versionData,replaceAll,purgeProject,cPut,cPatch,renameSheet,deleteSheet,align,zorder,pasteListDialog,createChain,taskDialog,captureError \
    > "$LOGS/cov.log" 2>&1 || { fail=1; grep "✗" "$LOGS/cov.log"; }
  grep -E "^TOTAL|покриття" "$LOGS/cov.log"
fi
# остаточна (стиснена) збірка: та, що публікується; основні e2e ще раз на ній
echo "== збірка (стиснена)"; node "$BUILD" > "$LOGS/build-min.log" 2>&1 || { fail=1; cat "$LOGS/build-min.log"; }; tail -2 "$LOGS/build-min.log"
SKIP_COV=1
for t in claude-e2e server-e2e; do run_e2e "$t (стиснена)" "$T/e2e/$t.js"; done
echo "журнали: $LOGS"
[ $fail -eq 0 ] && echo "УСЕ ЗЕЛЕНЕ" || echo "ЄЗБОЇ"
exit $fail
