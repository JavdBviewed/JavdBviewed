/**
 * @file dnrClient.ts
 * @description 内容脚本 → background 的播放防盗链规则通道（安装完成后再初始化播放器，避免首请求 403）
 * @module features/inlinePlayer
 */
export function installInlinePlayerDnr(url: string, referer: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        resolve();
        return;
      }
      chrome.runtime.sendMessage({ type: 'INLINE_PLAYER:SET_REFERER', payload: { url, referer } }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

export function clearInlinePlayerDnr(): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        resolve();
        return;
      }
      chrome.runtime.sendMessage({ type: 'INLINE_PLAYER:CLEAR_REFERER' }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch {
      resolve();
    }
  });
}
