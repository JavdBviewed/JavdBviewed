/** @file dashboardSender.ts @description 仅允许同扩展Dashboard顶层访问集合及备份 @module platform/browser */
export function isDashboardSenderAllowed(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || !sender.url || sender.frameId !== 0) return false;
  try {
    const url = new URL(sender.url); const expected = new URL(chrome.runtime.getURL('dashboard/dashboard.html'));
    return url.protocol === expected.protocol && url.host === expected.host && url.pathname === expected.pathname
      && !url.search && (sender.origin === undefined || sender.origin === `${expected.protocol}//${expected.host}`);
  } catch { return false; }
}
