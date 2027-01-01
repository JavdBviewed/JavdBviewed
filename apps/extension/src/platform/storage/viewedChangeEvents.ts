/**
 * @file viewedChangeEvents.ts
 * @description 番号库（viewed 记录）变化事件：写库成功后广播，页面/功能订阅后按需更新
 * @module platform/storage
 *
 * 立约缘由：此前「新作品页和番号库对账」靠回到页面时全量比一次，数据变了但人没切回页面
 * 就看不到。这里把「番号库写完了」做成一条跨上下文事件（只带变化的作品 id）：
 * 写入方在落库成功后调用 `notifyViewedChanged(ids)`，需要的功能用 `subscribeViewedChanges`
 * 订阅即可；订阅方只处理命中的 id，不用全量读库。
 *
 * 注意：`chrome.runtime.sendMessage` 不会投递回发送方自己，所以 `notifyViewedChanged`
 * 会先通知本上下文的订阅者，再广播给其它扩展页面。
 */

/** 跨上下文消息类型 */
export const VIEWED_CHANGED_MESSAGE_TYPE = 'DB:VIEWED_CHANGED';

/** 番号库变化事件载荷（只带变化的作品 id，不带整条记录） */
export interface ViewedChangedPayload {
  /** 发生变化的番号库记录 id（VideoRecord.id） */
  ids: string[];
  /** 变更时刻（Unix 毫秒） */
  at: number;
}

type ViewedChangeListener = (payload: ViewedChangedPayload) => void;

const listeners = new Set<ViewedChangeListener>();
let runtimeListenerAttached = false;

function normalizeIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function normalizePayload(raw: unknown): ViewedChangedPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const ids = normalizeIds((raw as { ids?: unknown }).ids);
  if (ids.length === 0) return null;
  const at = Number((raw as { at?: unknown }).at);
  return { ids, at: Number.isFinite(at) && at > 0 ? at : Date.now() };
}

function dispatchLocal(payload: ViewedChangedPayload): void {
  // 订阅者各自处理错误，一个订阅者抛错不影响其他人
  for (const listener of [...listeners]) {
    try {
      listener(payload);
    } catch {
      // 订阅方自己的问题不应回传给写入方
    }
  }
}

const runtimeMessageHandler = (message: unknown): boolean => {
  if (!message || typeof message !== 'object') return false;
  if ((message as { type?: unknown }).type !== VIEWED_CHANGED_MESSAGE_TYPE) return false;
  const payload = normalizePayload((message as { payload?: unknown }).payload);
  if (payload) dispatchLocal(payload);
  return false;
};

function ensureRuntimeListener(): void {
  if (runtimeListenerAttached) return;
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage?.addListener) return;
    chrome.runtime.onMessage.addListener(runtimeMessageHandler);
    runtimeListenerAttached = true;
  } catch {
    // 非扩展环境（用例/普通页面）没有 chrome.runtime，只保留本地通知
  }
}

function detachRuntimeListener(): void {
  if (!runtimeListenerAttached) return;
  try {
    chrome.runtime.onMessage.removeListener(runtimeMessageHandler);
  } catch {
    // 忽略清理异常
  }
  runtimeListenerAttached = false;
}

/**
 * 通知番号库有变化：先通知本上下文订阅者，再广播给其它扩展上下文。
 * 写入方在落库成功后调用；出任何错都不影响调用方，也不抛异常。
 */
export function notifyViewedChanged(ids: readonly string[]): void {
  const normalized = normalizeIds(ids);
  if (normalized.length === 0) return;
  const payload: ViewedChangedPayload = { ids: normalized, at: Date.now() };
  dispatchLocal(payload);
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function') {
      const maybePromise = chrome.runtime.sendMessage({
        type: VIEWED_CHANGED_MESSAGE_TYPE,
        payload,
      }) as unknown;
      // 没有监听方时 Promise 会 reject，静默忽略
      if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
        (maybePromise as Promise<unknown>).catch(() => undefined);
      }
    }
  } catch {
    // 跨上下文广播失败不影响本上下文与写入方
  }
}

/**
 * 订阅番号库变化事件。返回取消订阅函数（页面销毁时要调用，避免残留监听）。
 */
export function subscribeViewedChanges(listener: ViewedChangeListener): () => void {
  if (typeof listener !== 'function') return () => undefined;
  listeners.add(listener);
  ensureRuntimeListener();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) detachRuntimeListener();
  };
}

/** 用例用：清空订阅并移除 runtime 监听 */
export function resetViewedChangeEventsForTests(): void {
  listeners.clear();
  detachRuntimeListener();
}
