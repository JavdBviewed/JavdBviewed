/**
 * @file newWorksViewedChangeSync.ts
 * @description 番号库变化事件的局部对账：合并短时间内的连续事件，只刷新命中的新作品并按需重绘
 * @module dashboard/tabs
 *
 * 立约缘由：番号库写成功后广播「哪些作品 id 变了」，新作品页据此只对命中的作品做一次对账，
 * 不必等切回页面才看到状态变化。合并窗口避免连续标记多部作品时逐条查库、逐条重绘；
 * 页面不在前台/未初始化时忽略事件，交给回到页面时的强制全量对账兜底。
 */

/** 局部对账结果（这里只关心有没有更新） */
export interface NewWorksViewedChangeSyncResult {
  /** 状态有变化的作品数 */
  updated: number;
}

export interface NewWorksViewedChangeSyncOptions {
  /** 现在是否该处理（已初始化且当前就是新作品页）；不满足时忽略事件 */
  canApply: () => boolean;
  /** 局部对账：只处理这些番号库记录 id 命中的新作品 */
  apply: (ids: readonly string[]) => Promise<NewWorksViewedChangeSyncResult>;
  /** 有变化时重绘列表 */
  render: () => void;
  /** 连续事件的合并窗口，毫秒（默认 150） */
  mergeMs?: number;
  logInfo?: (message: string) => void;
  logError?: (message: string, error: unknown) => void;
}

export interface NewWorksViewedChangeSync {
  /** 收到一次番号库变化事件（可连续调用，窗口内合并） */
  handle(ids: readonly string[]): void;
  /** 取消未执行的合并任务并丢弃待处理 id */
  dispose(): void;
}

export function createNewWorksViewedChangeSync(
  options: NewWorksViewedChangeSyncOptions,
): NewWorksViewedChangeSync {
  const mergeMs = Math.max(0, options.mergeMs ?? 150);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingIds = new Set<string>();
  let disposed = false;

  const clearTimer = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const flush = async (): Promise<void> => {
    timer = null;
    const ids = [...pendingIds];
    pendingIds = new Set();
    if (ids.length === 0) return;
    // 合并窗口内页面切走/销毁：本次不处理也不重绘，回到页面时由强制全量对账补齐
    if (disposed || !options.canApply()) {
      options.logInfo?.(`[NewWorks] 番号库变化已跳过（页面不在前台或未初始化）：${ids.length} 条`);
      return;
    }
    try {
      const result = await options.apply(ids);
      if (result.updated > 0) {
        options.logInfo?.(`[NewWorks] 番号库变化已更新 ${result.updated} 个新作品状态`);
        // await 期间页面可能已切走或销毁，重绘前再确认一次
        if (!disposed && options.canApply()) options.render();
      }
    } catch (error) {
      options.logError?.('[NewWorks] 番号库变化局部对账失败', error);
    }
  };

  return {
    handle: ids => {
      if (disposed || !options.canApply()) return;
      for (const id of ids) {
        if (typeof id !== 'string') continue;
        const normalized = id.trim();
        if (normalized) pendingIds.add(normalized);
      }
      if (pendingIds.size === 0 || timer !== null) return;
      timer = setTimeout(() => { void flush(); }, mergeMs);
    },
    dispose: () => {
      disposed = true;
      clearTimer();
      pendingIds = new Set();
    },
  };
}
