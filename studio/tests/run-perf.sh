#!/bin/bash
# Заміри швидкодії окремо від основного набору (шум CI не валить bash tests/run-all.sh):
#   бенчмарк редактора на 500 / 2000 / 5000 блоків (JSON у stdout) і регресії швидкодії perf-e2e.
#   bash tests/run-perf.sh [розміри через кому]   напр.: bash tests/run-perf.sh 500,2000
T="$(cd "$(dirname "$0")" && pwd)"
export NODE_PATH="${NODE_PATH:-$(npm root -g)}"
for B in "$T/../build.js" "$T/../client/build.js"; do [ -f "$B" ] && { node "$B" > /dev/null || exit 1; break; }; done
fail=0
echo "== perf-e2e"; node "$T/e2e/perf-e2e.js" || fail=1
echo "== бенчмарк"; node "$T/e2e/bench.js" "${1:-500,2000,5000}" || fail=1
exit $fail
