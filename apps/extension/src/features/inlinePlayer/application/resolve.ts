/**
 * @file resolve.ts
 * @description 页内播放解析编排：番号 → 三源并行解析 → 选源（10s 预算 / 4s 中字窗）→ 结果缓存
 *              移植自 javbuddy `jbSmartPlay` 的解析与选源段；不做 PotPlayer、不做字幕。
 * @module features/inlinePlayer
 */
import { InlinePlayCache, inlineCacheKey, inlinePlayCache } from '../domain/cache';
import { pickByPriority } from '../domain/selection';
import {
  INLINE_SOURCE_ORDER,
  type InlineFetchText,
  type InlinePlayResolveResult,
  type InlineSourceAttempt,
  type InlineSourceId,
} from '../domain/types';
import { resolveInlineSource, type ResolveInlineSourceOptions } from '../sources/resolveSource';
import { inlinePlayerFetchText } from './fetchAdapter';

/** 整体解析预算（照搬参考实现：普通番号 10s） */
export const INLINE_RESOLVE_BUDGET_MS = 10_000;
/** 中字优先等待窗（窗过用最快成功源，不回头） */
export const INLINE_SUB_WAIT_MS = 4_000;
/** 源进入 Cloudflare 过验/真实标签回退后放宽的整体预算（对齐参考实现 26s） */
export const INLINE_CF_RESOLVE_BUDGET_MS = 26_000;

export interface ResolveInlinePlayOptions {
  code: string;
  title?: string;
  /** 换下一个源：跳过已经试过的源 */
  skipSourceIds?: readonly InlineSourceId[];
  fetchText?: InlineFetchText;
  cache?: InlinePlayCache;
  budgetMs?: number;
  subWaitMs?: number;
  /** 忽略缓存强制重解析（换源/重试按钮） */
  force?: boolean;
  /** 每个源落定时回调（供弹层实时显示源列表状态：可播 / 不可用） */
  onAttempt?: (attempt: InlineSourceAttempt) => void;
  /** 网络类失败重试延迟（默认 1500ms） */
  retryDelayMs?: number;
  /** 测试注入：覆盖 Cloudflare 后台过验 */
  ensurePassed?: (url: string) => Promise<boolean>;
  /** 测试注入：覆盖真实标签抓 HTML */
  fetchViaTab?: (url: string) => Promise<string | null>;
  /** Cloudflare 回退触发后的总预算（默认 26s） */
  cfBudgetMs?: number;
}

function orderAttempts(attempts: readonly InlineSourceAttempt[]): InlineSourceAttempt[] {
  return [...attempts].sort(
    (a, b) => INLINE_SOURCE_ORDER.indexOf(a.sourceId) - INLINE_SOURCE_ORDER.indexOf(b.sourceId),
  );
}

function buildDiag(attempts: readonly InlineSourceAttempt[], skipped: readonly InlineSourceId[]): string {
  const parts = orderAttempts(attempts).map((a) => `${a.sourceId}:${a.ok ? 'ok' : a.reason}`);
  for (const id of INLINE_SOURCE_ORDER) {
    if (skipped.includes(id)) continue;
    if (!attempts.some((a) => a.sourceId === id)) {
      parts.push(`${id}:预算内未落定`);
    }
  }
  return parts.join(' / ');
}

/** 手动切源：只解析指定的一个源（弹层源列表点击“选择/重试”时用），异常折成失败结果 */
export async function resolveSingleInlineSource(
  sourceId: InlineSourceId,
  code: string,
  options: ResolveInlineSourceOptions = {},
): Promise<InlineSourceAttempt> {
  const normalized = String(code || '').trim().toUpperCase();
  try {
    return await resolveInlineSource(sourceId, normalized, inlinePlayerFetchText, options);
  } catch (error) {
    return { ok: false, sourceId, reason: error instanceof Error ? error.message : '解析异常' };
  }
}

/**
 * 解析指定番号的可播源。
 * - 成功：返回胜出的 m3u8 与源；JavRate 的签名地址带 ~157s token，不进 180s 成功缓存；
 * - 失败：各源原因汇总进 diag，失败结果缓存 15s（重试按钮由调用方清缓存）。
 */
export async function resolveInlinePlay(options: ResolveInlinePlayOptions): Promise<InlinePlayResolveResult> {
  const code = String(options.code || '').trim().toUpperCase();
  const title = options.title;
  const fetchText = options.fetchText ?? inlinePlayerFetchText;
  const cache = options.cache ?? inlinePlayCache;
  const budgetMs = options.budgetMs ?? INLINE_RESOLVE_BUDGET_MS;
  const subWaitMs = options.subWaitMs ?? INLINE_SUB_WAIT_MS;
  const skipped = options.skipSourceIds ?? [];
  const force = options.force === true;
  const key = inlineCacheKey(code, title);

  if (!code) {
    return { status: 'fail', code: '', diag: '空番号', attempts: [] };
  }

  // 换源/重试一律跳过缓存：上一次失败结果不该拦住另一个源或重试
  if (!force && skipped.length === 0) {
    const hit = cache.get(key);
    if (hit) return hit;
  }

  const sourceIds = INLINE_SOURCE_ORDER.filter((id) => !skipped.includes(id));
  const attempts: InlineSourceAttempt[] = [];
  let notifyCfFallback: () => void = () => undefined;
  const cfFallbackSignal = new Promise<void>((resolve) => {
    notifyCfFallback = resolve;
  });
  const sourceOptions: ResolveInlineSourceOptions = {
    retryDelayMs: options.retryDelayMs,
    ensurePassed: options.ensurePassed,
    fetchViaTab: options.fetchViaTab,
    onCfFallback: () => notifyCfFallback(),
  };
  const tasks = sourceIds.map(async (id) => {
    let attempt: InlineSourceAttempt;
    try {
      attempt = await resolveInlineSource(id, code, fetchText, sourceOptions);
    } catch (error) {
      attempt = {
        ok: false,
        sourceId: id,
        reason: error instanceof Error ? error.message : '解析异常',
      };
    }
    attempts.push(attempt);
    try {
      options.onAttempt?.(attempt);
    } catch {
      /* 展示回调异常不影响解析 */
    }
    return attempt;
  });

  const winner = await pickByPriority(tasks, budgetMs, {
    subPrefer: true,
    subWaitMs,
    extendBudget: {
      signal: cfFallbackSignal,
      budgetMs: Math.max(budgetMs, options.cfBudgetMs ?? INLINE_CF_RESOLVE_BUDGET_MS),
    },
  });

  if (winner && winner.ok) {
    const result: InlinePlayResolveResult = {
      status: 'ok',
      code,
      url: winner.url,
      sourceId: winner.sourceId,
      hasSub: winner.hasSub,
      referer: winner.referer,
      attempts: orderAttempts(attempts),
    };
    // JavRate 签名地址寿命 ~157s < 180s 缓存窗口，缓存命中即黑屏，因此不写成功缓存
    if (winner.sourceId !== 'JavRate') {
      cache.set(key, result);
    }
    return result;
  }

  const failure: InlinePlayResolveResult = {
    status: 'fail',
    code,
    diag: buildDiag(attempts, skipped),
    attempts: orderAttempts(attempts),
  };
  cache.set(key, failure);
  return failure;
}
