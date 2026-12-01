/**
 * @file siteStructureProbeHandler.ts
 * @description 后台按标签页跑结构探针：只回结构，供定解析层用
 * @module apps/background
 *
 * 边界（三条都要过）：
 * 1. 只接受扩展自己的页面发起（扩展页控制台），网页脚本拿不到这个入口；
 * 2. 目标标签页必须是当前窗口的活动页，且能读到 URL；
 * 3. 注入的函数是 `probeStructure`，它一次都不读文本/链接/图片地址，所以回传内容里没有页面数据。
 * 结果不写日志、不落存储，只回给发起方。
 */
import { probeStructure, type StructureProbeResult } from '../../features/siteSupport/domain/structureProbe';
import {
  isStructureProbeRequest,
  STRUCTURE_PROBE_MESSAGE_TYPE,
  type StructureProbeResponse,
} from '../../shared/protocols/structureProbeMessage';

export { STRUCTURE_PROBE_MESSAGE_TYPE };
export type { StructureProbeRequest, StructureProbeResponse } from '../../shared/protocols/structureProbeMessage';

/** 只接受扩展自身页面的请求：网页内容脚本不允许调用。 */
function isExtensionSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id) return false;
  const url = typeof sender.url === 'string' ? sender.url : '';
  if (!url) return false;
  try {
    return new URL(url).origin === new URL(chrome.runtime.getURL('/')).origin;
  } catch {
    return false;
  }
}

/**
 * 只按已知字段重建结果：注入回来的对象即便多了别的东西，也不会被转手带出去。
 */
function projectStructureProbeResult(raw: StructureProbeResult | undefined | null): StructureProbeResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const page = raw.page;
  if (!page || typeof page !== 'object' || typeof page.host !== 'string') return null;
  if (!Array.isArray(raw.candidates)) return null;
  const candidates = raw.candidates.filter(item => Boolean(
    item && typeof item === 'object' && typeof item.itemTag === 'string' && typeof item.itemCount === 'number' && Array.isArray(item.itemClassNames),
  ));
  return {
    schemaVersion: 1,
    page: {
      host: page.host.toLowerCase(),
      pathSegmentCount: typeof page.pathSegmentCount === 'number' ? page.pathSegmentCount : 0,
      pathSegmentShapes: Array.isArray(page.pathSegmentShapes)
        ? page.pathSegmentShapes.filter(shape => shape === 'word' || shape === 'numeric' || shape === 'token')
        : [],
      hasQuery: page.hasQuery === true,
      hasHash: page.hasHash === true,
    },
    candidates,
    scannedElementCount: typeof raw.scannedElementCount === 'number' ? raw.scannedElementCount : 0,
  };
}

async function activeTabId(): Promise<number | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  const id = typeof tab?.id === 'number' ? tab.id : null;
  if (id === null) return null;
  const url = String(tab.url ?? '');
  // 扩展自己的页面、浏览器内部页与 about: 不作为目标
  if (!/^https?:/i.test(url)) return null;
  return id;
}

export async function runSiteStructureProbe(
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<StructureProbeResponse> {
  try {
    if (!isStructureProbeRequest(message)) return { ok: false, reason: 'probe-failed' };
    if (!isExtensionSender(sender)) return { ok: false, reason: 'not-extension-page' };
    if (typeof chrome?.scripting?.executeScript !== 'function' || !chrome.tabs?.query) return { ok: false, reason: 'not-injectable' };

    const tabId = await activeTabId();
    if (tabId === null) return { ok: false, reason: 'no-active-tab' };

    const injected = await chrome.scripting.executeScript({
      target: { tabId },
      func: probeStructure,
      args: [{
        minItems: message.minItems,
        maxCandidates: message.maxCandidates,
        maxDepth: message.maxDepth,
      }],
    });
    const result = projectStructureProbeResult(injected?.[0]?.result as StructureProbeResult | undefined);
    if (!result) return { ok: false, reason: 'probe-failed' };
    return { ok: true, result, tabId, host: result.page.host };
  } catch {
    // 不回显任何异常详情：里面可能带页面 URL 之外的信息
    return { ok: false, reason: 'probe-failed' };
  }
}
