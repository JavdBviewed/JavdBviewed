/**
 * @file runE2eLayer.ts
 * @description 按层跑真浏览器用例并给出可读读数。
 *   gate = 合成夹具层：只跑本机合成站点/夹具的用例，**跳过视为失败**；
 *   live = 真站/真容器验收层：外部前置不稳定，跳过如实记成「未执行」，不算通过。
 *   分层名单在 tests/extension-e2e/layers.json，跑前先用 scripts/e2eLayers.ts 自校验。
 * @module scripts
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLayers } from './e2eLayers';
import type { KnownDisabled, LayerOverride } from './e2eLayers';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = 'playwright.extension.config.ts';
const PLAYWRIGHT_BIN = path.join(ROOT, 'node_modules', '.bin', 'playwright');

export type RunLayer = 'gate' | 'live';

interface PlaywrightStats {
  expected: number;
  skipped: number;
  unexpected: number;
  flaky: number;
  duration: number;
}

interface PlaywrightJsonReport {
  stats?: Partial<PlaywrightStats>;
  errors?: Array<{ message?: string }>;
}

interface RunOutcome {
  /** 一次 playwright 调用的读数 */
  stats: PlaywrightStats;
  exitCode: number;
  /** 报告里的顶层错误（多为启动失败） */
  errors: string[];
}

const EMPTY_STATS: PlaywrightStats = { expected: 0, skipped: 0, unexpected: 0, flaky: 0, duration: 0 };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m${String(seconds).padStart(2, '0')}s`;
}

/**
 * 调一次 playwright。文件列表与 grep 都在这里给定：
 * 排除项用 --grep-invert（登记过的 fixme、拆到另一层的用例），报告走 json 落到临时文件，
 * 终端同时保留 list 输出便于人工看是哪条红。
 */
function runPlaywright(files: string[], invertTitles: string[], grepTitles: string[]): RunOutcome {
  const reportPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-layer-')), 'report.json');
  const args = ['test', `--config=${CONFIG}`, '--reporter=list,json', ...files];
  if (invertTitles.length > 0) {
    args.push(`--grep-invert=${invertTitles.map(escapeRegExp).join('|')}`);
  }
  if (grepTitles.length > 0) {
    args.push(`--grep=${grepTitles.map(escapeRegExp).join('|')}`);
  }
  const started = Date.now();
  const result = spawnSync(PLAYWRIGHT_BIN, args, {
    cwd: ROOT,
    stdio: 'inherit',
    // 与真浏览器统一跑法同口径：不读本机 Chrome 用户数据（Linux 上没有那份数据，读了必然整批红），
    // 每条用例用自己的隔离 profile。
    env: { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath },
  });
  const elapsed = Date.now() - started;
  let report: PlaywrightJsonReport = {};
  if (fs.existsSync(reportPath)) {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as PlaywrightJsonReport;
  }
  const stats = report.stats ?? {};
  return {
    stats: {
      expected: stats.expected ?? 0,
      skipped: stats.skipped ?? 0,
      unexpected: stats.unexpected ?? 0,
      flaky: stats.flaky ?? 0,
      duration: stats.duration ?? elapsed,
    },
    exitCode: result.status ?? 1,
    errors: (report.errors ?? []).map((entry) => entry.message ?? '').filter((text) => text.length > 0),
  };
}

function sumStats(left: PlaywrightStats, right: PlaywrightStats): PlaywrightStats {
  return {
    expected: left.expected + right.expected,
    skipped: left.skipped + right.skipped,
    unexpected: left.unexpected + right.unexpected,
    flaky: left.flaky + right.flaky,
    duration: left.duration + right.duration,
  };
}

function filesFor(result: ReturnType<typeof validateLayers>, layer: RunLayer): string[] {
  return (layer === 'live' ? result.live : result.synthetic).map((file) => path.join('tests/extension-e2e', file));
}

function overridesFor(result: ReturnType<typeof validateLayers>, layer: RunLayer): LayerOverride[] {
  return result.overrides.filter((entry) => entry.layer === layer);
}

function knownDisabledIn(result: ReturnType<typeof validateLayers>, layer: RunLayer): KnownDisabled[] {
  const layerFiles = new Set(layer === 'live' ? result.live : result.synthetic);
  return result.knownDisabled.filter((entry) => layerFiles.has(entry.file));
}

function printReport(
  layer: RunLayer,
  files: string[],
  stats: PlaywrightStats,
  excluded: string[],
  disabled: number,
  scoped: boolean,
): boolean {
  const label = layer === 'gate' ? '合成夹具层（gate，skip 视为失败）' : '真站/真容器验收层（live）';
  const total = stats.expected + stats.skipped + stats.unexpected + stats.flaky;
  console.log('');
  console.log(`==== ${label} ====`);
  if (scoped) {
    console.log('范围受限（调试用）：只跑了下面列出的文件，这一趟的结果不能当门禁结论。');
  }
  console.log(`文件 ${files.length} 个｜用例 ${total} 条｜用时 ${formatDuration(stats.duration)}`);
  if (scoped) {
    for (const file of files) console.log(`  本次文件：${file}`);
  }
  if (layer === 'gate') {
    console.log(`通过 ${stats.expected} ｜ 跳过 ${stats.skipped}（必须为 0） ｜ 失败 ${stats.unexpected} ｜ 偶发通过 ${stats.flaky}`);
  } else {
    console.log(`通过 ${stats.expected} ｜ 跳过（未执行） ${stats.skipped} ｜ 失败 ${stats.unexpected} ｜ 偶发通过 ${stats.flaky}`);
  }
  for (const title of excluded) {
    console.log(`  未纳入本次执行：${title}`);
  }
  if (disabled > 0) {
    console.log(`  已登记 fixme（永久禁用，不参与门禁）：${disabled} 条`);
  }

  const problems: string[] = [];
  if (total === 0) problems.push('一条用例都没跑到（文件清单或过滤条件有问题）');
  if (stats.unexpected > 0) problems.push(`失败 ${stats.unexpected} 条`);
  if (layer === 'gate' && stats.skipped > 0) problems.push(`合成夹具层出现 ${stats.skipped} 条跳过（skip 视为失败）`);

  if (problems.length > 0) {
    console.log(`判定：FAIL — ${problems.join('；')}`);
    return false;
  }
  // 真站层全部前置缺失时，跑完只有跳过：不算通过，也不算产品失败，单列 NO-RUN
  if (layer === 'live' && stats.expected === 0) {
    console.log(`判定：NO-RUN — ${stats.skipped} 条全部未执行（外部前置缺失），本次没有验收任何东西`);
    return true;
  }
  console.log('判定：PASS');
  return true;
}

function main(argv: string[]): number {
  const layer = argv[0];
  if (layer !== 'gate' && layer !== 'live') {
    console.error('用法：runE2eLayer.ts <gate|live> [调试用的 spec 文件名…]');
    return 2;
  }
  const result = validateLayers(ROOT);
  if (!result.ok) {
    console.error('[layers] 分层名单自校验失败，先修名单再跑：');
    for (const error of result.errors) console.error(`  - ${error}`);
    return 2;
  }

  const scope = argv.slice(1).map((entry) => path.basename(entry.replace(/^.*tests\/extension-e2e\//, '')));
  const allFiles = filesFor(result, layer);
  const files = scope.length > 0
    ? allFiles.filter((file) => scope.includes(path.basename(file)))
    : allFiles;
  if (files.length === 0) {
    console.error(`[layers] 调试范围里没有${layer === 'gate' ? '合成夹具层' : '真站层'}的文件：${scope.join(', ')}`);
    return 2;
  }
  const splits = overridesFor(result, layer);
  const splitFiles = Array.from(new Set(splits.map((entry) => entry.file)))
    .filter((file) => scope.length === 0 || scope.includes(path.basename(file)));
  const scopedSplits = splits.filter((entry) => splitFiles.some((file) => path.basename(file) === entry.file));
  const disabled = knownDisabledIn(result, layer);
  const splittingOut = result.overrides.filter((entry) => entry.layer !== layer);

  // 主跑：整层文件。gate 用 --grep-invert 排掉「已登记 fixme」与「已拆到真站层」的用例；
  // 真站层整文件都算本层，只需要排掉已登记 fixme。
  const invert = layer === 'gate'
    ? [...disabled.map((entry) => entry.test), ...splittingOut.map((entry) => entry.test)]
    : disabled.map((entry) => entry.test);
  let stats = EMPTY_STATS;
  let ok = true;
  const mainOutcome = runPlaywright(files, invert, []);
  stats = sumStats(stats, mainOutcome.stats);
  if (mainOutcome.exitCode !== 0) ok = false;
  for (const message of mainOutcome.errors) console.error(`[playwright] ${message}`);

  // 拆分用例单独一趟：它们所在文件属于另一层，只能靠标题过滤挑出来
  if (scopedSplits.length > 0) {
    const splitOutcome = runPlaywright(splitFiles, [], scopedSplits.map((entry) => entry.test));
    stats = sumStats(stats, splitOutcome.stats);
    if (splitOutcome.exitCode !== 0) ok = false;
    for (const message of splitOutcome.errors) console.error(`[playwright] ${message}`);
  }

  const pass = printReport(layer, [...files, ...splitFiles], stats, invert, disabled.length, scope.length > 0);
  return pass && ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
