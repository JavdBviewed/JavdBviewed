/**
 * @file newWorksReturnSync.ts
 * @description 回到新作品页时的重新对比触发器：标签切回可见 / 窗口重新聚焦时跑一次番号库对比
 * @module dashboard/tabs
 *
 * 立约缘由：新作品的已读/未读只看番号库状态（打开作品页只负责打开，不代标已读）。
 * 用户点开作品看完切回来时，如果只等页面初始化或 5 分钟一次的后台同步，列表不会立刻变。
 * 这里在页面重新可见/聚焦时触发一次对比，把状态变化带回列表。
 */

export interface NewWorksReturnSyncTriggerOptions {
  /** 是否该触发（已初始化且当前就是新作品页） */
  canSync: () => boolean;
  /** 触发一次同步（调用方自己决定是强制对比还是走节流） */
  sync: () => Promise<void> | void;
  /** 两次触发之间的最小间隔，毫秒（默认 1000） */
  throttleMs?: number;
  now?: () => number;
  doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  win?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

export interface NewWorksReturnSyncTrigger {
  dispose(): void;
}

export function createNewWorksReturnSyncTrigger(
  options: NewWorksReturnSyncTriggerOptions,
): NewWorksReturnSyncTrigger {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const now = options.now ?? Date.now;
  const throttleMs = Math.max(0, options.throttleMs ?? 1000);
  let lastFiredAt = -Infinity;

  const fire = (): void => {
    if (!options.canSync()) return;
    const at = now();
    if (at - lastFiredAt < throttleMs) return;
    lastFiredAt = at;
    void options.sync();
  };
  const onVisibilityChange = (): void => {
    if (doc.visibilityState === 'visible') fire();
  };
  const onFocus = (): void => fire();

  doc.addEventListener('visibilitychange', onVisibilityChange);
  win.addEventListener('focus', onFocus);

  return {
    dispose: () => {
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      win.removeEventListener('focus', onFocus);
    },
  };
}
