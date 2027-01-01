/**
 * @file dnrRules.ts
 * @description dnrRules
 * @module apps/background
 */
export function installCoversRefererDNR(): void {
  try {
    const ruleId = 20001;
    chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [ruleId],
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'referer', operation: 'set', value: 'https://javdb.com/' },
            ],
          },
          condition: {
            regexFilter: '^https?:\\/\\/([a-z0-9-]+\\.)?jdbstatic\\.com\\/covers\\/.*',
            resourceTypes: ['image'],
          },
        },
      ],
    }, () => {
      try { console.info('[Background] DNR rule for covers referer installed'); } catch {}
    });
  } catch (e: any) {
    try { console.warn('[Background] Failed to install DNR rule:', e?.message || e); } catch {}
  }
}

/**
 * JHS 评论 API（jdforrepam.com）拒绝一切带 Origin 头的请求（只认无 Origin 的移动端客户端；
 * 实测带 Origin 即 InvalidAppKey）。MV3 后台 fetch 会自动附带 Origin: chrome-extension://…，
 * 故用 DNR 对该域名的请求移除 Origin 头。
 */
export function installJdApiOriginDNR(): void {
  try {
    const ruleId = 20002;
    chrome.declarativeNetRequest.updateDynamicRules({
      // 20003 为诊断期临时规则（移除 Chrome 附加头），一并清掉避免残留
      removeRuleIds: [ruleId, 20003],
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'origin', operation: 'remove' },
            ],
          },
          condition: {
            regexFilter: '^https://jdforrepam\\.com/',
            resourceTypes: ['xmlhttprequest'],
          },
        },
      ],
    }, () => {
      try { console.info('[Background] DNR rule for jd-api origin installed'); } catch {}
    });
  } catch (e: any) {
    try { console.warn('[Background] Failed to install DNR rule:', e?.message || e); } catch {}
  }
}
