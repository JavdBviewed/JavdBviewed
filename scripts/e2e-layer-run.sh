#!/bin/bash
# 本机跑真浏览器分层用例：同一把全局排他锁 + 重打产物 + 虚拟屏，口径与 e2e-run.sh 一致。
# 用法：bash scripts/e2e-layer-run.sh gate|live
set -u
LAYER="${1:?用法: e2e-layer-run.sh gate|live}"
case "$LAYER" in
  gate|live) ;;
  *) echo "未知层次：$LAYER（只接受 gate|live）" >&2; exit 2 ;;
esac
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCK="${JAVDB_E2E_LOCK:-/tmp/r58/e2e.lock}"
flock "$LOCK" bash -c "
  cd '$ROOT' || exit 1
  JAVDB_BUILD_SKIP_VERSION_BUMP=1 pnpm run build:extension >/tmp/r58/e2e-build.log 2>&1 || exit 1
  git checkout -- version.json 2>/dev/null
  JAVDB_EXTENSION_USE_CHROME_DATA=0 xvfb-run -a pnpm run test:e2e:$LAYER
"