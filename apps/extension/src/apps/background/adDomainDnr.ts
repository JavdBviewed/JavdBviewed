/**
 * @file adDomainDnr.ts
 * @description 广告域名 DNR 动态拦截：MissAV 换皮域名生态（考证 §5）的域级闸门。
 *              动态规则占用保留段 [AD_BLOCK_RULE_ID_BASE, AD_BLOCK_RULE_ID_MAX]，
 *              与 covers-referer 规则（20001）互不触碰；清单口径与内容侧 DOM 清理共用
 *              resolveMissavAdDomains，设置变更后按签名差异重同步。
 * @module apps/background
 */
import { getSettings } from '../../utils/storage';
import { resolveMissavAdDomains } from '../../features/siteAdRemoval';
import type { SiteAdRemovalSettings } from '../../types';

/** 广告域拦截保留段基址：与 20001 referer 规则、静态规则段均错开。 */
export const AD_BLOCK_RULE_ID_BASE = 21000;
/** 保留段上限：容量 64 条（Chrome 动态规则上限 30000，此处留足轮换余量）。 */
export const AD_BLOCK_RULE_ID_MAX = 21063;

type AdBlockRule = chrome.declarativeNetRequest.Rule;

/**
 * 域名清单 → block 规则组：`||{domain}^` 域锚定，资源类型覆盖 SSR/嵌入 iframe（sub_frame）、
 * SDK 脚本（script）、popunder 跳转目标（main_frame）及常见取回通道。
 * 超出保留段容量的域被截断（宁可少拦也不越段误伤其他规则）。
 */
export function buildAdBlockDnrRules(domains: readonly string[]): AdBlockRule[] {
  const capacity = AD_BLOCK_RULE_ID_MAX - AD_BLOCK_RULE_ID_BASE + 1;
  return domains.slice(0, capacity).map((domain, index) => ({
    id: AD_BLOCK_RULE_ID_BASE + index,
    priority: 1,
    action: { type: 'block' as chrome.declarativeNetRequest.RuleActionType },
    condition: {
      urlFilter: `||${domain}^`,
      resourceTypes: [
        'main_frame',
        'sub_frame',
        'script',
        'xmlhttprequest',
        'websocket',
        'image',
        'media',
        'font',
        'other',
      ] as chrome.declarativeNetRequest.ResourceType[],
    },
  }));
}

function readSiteAdRemoval(settings: unknown): Partial<SiteAdRemovalSettings> | undefined {
  return (settings as { siteAdRemoval?: Partial<SiteAdRemovalSettings> } | null | undefined)?.siteAdRemoval;
}

/**
 * 拦截生效面签名：主开关 + 生效域名清单。无关设置保存不触发规则重写，
 * 只有会影响 DNR 输出的字段变化才比对出差异。
 */
export function adBlockSettingsSignature(settings: unknown): string {
  const sa = readSiteAdRemoval(settings);
  const enabled = sa?.enabled !== false;
  return `${enabled}|${resolveMissavAdDomains(sa).join(',')}`;
}

/**
 * 用当前设置整体替换保留段规则（启用=新清单，停用=清空保留段）。
 * 仅触碰 [BASE, MAX] 内的既有规则 id，其余动态规则（如 20001 referer）零改动。
 * 非扩展环境（无 DNR API）静默跳过。
 */
export async function syncAdBlockDnrRules(settings: unknown): Promise<void> {
  const dnr = typeof chrome !== 'undefined' ? chrome.declarativeNetRequest : undefined;
  if (!dnr?.updateDynamicRules || !dnr?.getDynamicRules) return;
  const sa = readSiteAdRemoval(settings);
  const enabled = sa?.enabled !== false;
  const addRules = enabled ? buildAdBlockDnrRules(resolveMissavAdDomains(sa)) : [];
  try {
    const existing = await new Promise<chrome.declarativeNetRequest.Rule[]>(resolve => {
      dnr.getDynamicRules(rules => resolve(rules || []));
    });
    const removeRuleIds = existing
      .map(rule => rule.id)
      .filter(id => id >= AD_BLOCK_RULE_ID_BASE && id <= AD_BLOCK_RULE_ID_MAX);
    await new Promise<void>(resolve => {
      dnr.updateDynamicRules({ removeRuleIds, addRules }, () => resolve());
    });
  } catch (error) {
    console.warn('[Background] Failed to sync ad-block DNR rules:', (error as any)?.message || error);
  }
}

let listenerInstalled = false;

/**
 * 启动入口：读设置做一次同步，并挂 storage.onChanged 监听——
 * local 区 settings 键变化且拦截面签名不同才重同步（避免无关保存引发规则抖动）。
 * loadSettings 可注入以便单测；默认走扩展存储。
 */
export function installAdBlockDnr(loadSettings: () => Promise<unknown> = getSettings): void {
  void Promise.resolve(loadSettings())
    .then(settings => syncAdBlockDnrRules(settings))
    .catch(() => {});
  if (listenerInstalled) return;
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged?.addListener) return;
  listenerInstalled = true;
  chrome.storage.onChanged.addListener((changes, areaName) => {
    try {
      if (areaName !== 'local' || !changes['settings']) return;
      const entry = changes['settings'] as { oldValue?: unknown; newValue?: unknown };
      if (adBlockSettingsSignature(entry.oldValue) === adBlockSettingsSignature(entry.newValue)) return;
      void syncAdBlockDnrRules(entry.newValue);
    } catch (error) {
      console.warn('[Background] Ad-block DNR resync failed:', (error as any)?.message || error);
    }
  });
}
