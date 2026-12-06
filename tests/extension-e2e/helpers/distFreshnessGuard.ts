/**
 * @file distFreshnessGuard.ts
 * @description 真浏览器用例跑之前的体检：产物必须是当前这枚提交打出来的
 * @module tests/extension-e2e/helpers
 *
 * 立约原因（12-06 一天之内三次踩到，其中两次是我自己）：
 * 真浏览器用例加载的是 `dist/`，而 `dist/` 只有在跑过构建之后才跟着代码走。
 * 同一天出现的三种事故形状：
 * 1. 合并完直接跑用例 → 拿到旧产物，得到一条假红（我自己在 `d9fdd8df7` 与 `3e9b90aa1` 各犯一次）；
 * 2. 用跳过版本自增的构建做验证 → 旧构建不重算指纹，产物里写着上一枚提交号，事后无法分辨这枚包是谁；
 * 3. 变异验证改了产品代码没重打产物 → 绿灯是假的。
 * 这个体检把"产物与提交对不上"从"事后靠人记住"变成"开跑就拒绝"。
 *
 * 判定依据是构建写进 `.env.local` 的指纹（`+<提交短号>…`）与 `git rev-parse --short HEAD` 对比；
 * 需要故意跑一枚旧产物（例如回滚验证用发布件）时，显式设 `JAVDB_E2E_ALLOW_STALE_DIST=1` 放行。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright 以 ES 模块加载本文件，这里不能用 __dirname。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function readBuildId(): string | null {
  const envPath = path.join(ROOT, '.env.local');
  if (!existsSync(envPath)) return null;
  const line = readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .find(row => row.startsWith('VITE_APP_BUILD_ID='));
  return line ? line.slice('VITE_APP_BUILD_ID='.length).trim() : null;
}

function headShort(): string {
  return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
}

export default function distFreshnessGuard(): void {
  if (process.env.JAVDB_E2E_ALLOW_STALE_DIST === '1') {
    console.log('[e2e] 已显式放行旧产物（JAVDB_E2E_ALLOW_STALE_DIST=1）');
    return;
  }

  const manifest = path.join(ROOT, 'dist', 'manifest.json');
  if (!existsSync(manifest)) {
    throw new Error(
      '[e2e] 没有 dist/manifest.json：真浏览器用例加载的是构建产物，请先执行 '
      + '`JAVDB_BUILD_SKIP_VERSION_BUMP=1 pnpm run build:extension`',
    );
  }

  const buildId = readBuildId();
  if (!buildId) {
    throw new Error(
      '[e2e] .env.local 里没有 VITE_APP_BUILD_ID：产物指纹无从核对，请先执行 '
      + '`JAVDB_BUILD_SKIP_VERSION_BUMP=1 pnpm run build:extension`',
    );
  }

  const built = buildId.replace(/^\+/, '').split('-')[0];
  // 未提交的改动也要拦：产物写着 -dirty- / -staged- 时，代码与提交不是一回事。
  // 只比提交号会放行「拿工作区改动打的产物去验某枚提交」这种混淆（12-06 实测到的盲区）。
  const builtFromDirtyTree = /-(dirty|staged)-/.test(buildId);
  const current = headShort();
  if (built !== current || (builtFromDirtyTree && !process.env.JAVDB_E2E_ALLOW_DIRTY_DIST)) {
    throw new Error(
      `[e2e] 产物与提交对不上：dist 是 ${built}${builtFromDirtyTree ? '（带未提交改动）' : ''} 打的，当前 HEAD 是 ${current}。\n`
      + '      改完代码不重打产物，测的就是旧包（12-06 一天三次踩到，两次得到假红）。\n'
      + '      请先执行：JAVDB_BUILD_SKIP_VERSION_BUMP=1 pnpm run build:extension\n'
      + '      确要跑这枚旧产物（如回滚验证）时：JAVDB_E2E_ALLOW_STALE_DIST=1',
    );
  }
}
