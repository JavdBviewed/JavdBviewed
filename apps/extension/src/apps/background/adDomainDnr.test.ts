/**
 * @file adDomainDnr.test.ts
 * @description 广告域名 DNR 动态规则：规则生成、签名比对、同步写入与设置变更监听（chrome 全桩）。
 * @module apps/background
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AD_BLOCK_RULE_ID_BASE,
  AD_BLOCK_RULE_ID_MAX,
  adBlockSettingsSignature,
  buildAdBlockDnrRules,
  syncAdBlockDnrRules,
} from './adDomainDnr';

function stubDnr(existing: Array<{ id: number }>) {
  const updateDynamicRules = vi.fn((_req: unknown, cb?: () => void) => { cb?.(); });
  const getDynamicRules = vi.fn((cb: (rules: Array<{ id: number }>) => void) => cb(existing));
  const storageListeners: Array<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void> = [];
  const onChanged = {
    addListener: vi.fn((fn: (typeof storageListeners)[number]) => { storageListeners.push(fn); }),
  };
  vi.stubGlobal('chrome', {
    declarativeNetRequest: { updateDynamicRules, getDynamicRules },
    storage: { onChanged, local: { get: vi.fn((_k: unknown, cb: (v: Record<string, unknown>) => void) => cb({})) } },
  });
  return { updateDynamicRules, getDynamicRules, storageListeners };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('buildAdBlockDnrRules', () => {
  it('每域一条 block 规则，id 从保留段基址连续分配，urlFilter 域锚定', () => {
    const rules = buildAdBlockDnrRules(['mavrtracktor.com', 'tsyndicate.com']);
    expect(rules).toHaveLength(2);
    expect(rules[0].id).toBe(AD_BLOCK_RULE_ID_BASE);
    expect(rules[1].id).toBe(AD_BLOCK_RULE_ID_BASE + 1);
    for (const rule of rules) {
      expect(rule.action.type).toBe('block');
    }
    expect(rules[0].condition.urlFilter).toBe('||mavrtracktor.com^');
    expect(rules[1].condition.urlFilter).toBe('||tsyndicate.com^');
    // 资源类型必须覆盖：SSR iframe（sub_frame）、SDK 脚本（script）、popunder 跳转目标（main_frame）
    for (const type of ['sub_frame', 'script', 'main_frame', 'xmlhttprequest', 'websocket']) {
      expect(rules[0].condition.resourceTypes).toContain(type);
    }
  });

  it('空清单生成空规则组；超出保留段容量的域被截断', () => {
    expect(buildAdBlockDnrRules([])).toEqual([]);
    const capacity = AD_BLOCK_RULE_ID_MAX - AD_BLOCK_RULE_ID_BASE + 1;
    const many = Array.from({ length: capacity + 10 }, (_, i) => `d${i}.example.com`);
    const rules = buildAdBlockDnrRules(many);
    expect(rules).toHaveLength(capacity);
    expect(rules[rules.length - 1].id).toBe(AD_BLOCK_RULE_ID_MAX);
  });
});

describe('adBlockSettingsSignature', () => {
  it('主开关与生效清单共同参与签名；缺省设置等价默认开+默认清单', () => {
    const baseline = adBlockSettingsSignature({ siteAdRemoval: { enabled: true } });
    expect(adBlockSettingsSignature({} as never)).toBe(baseline);
    expect(adBlockSettingsSignature({ siteAdRemoval: { enabled: false } })).not.toBe(baseline);
    expect(adBlockSettingsSignature({ siteAdRemoval: { enabled: true, missavAdDomains: ['evil.example'] } })).not.toBe(baseline);
  });
});

describe('syncAdBlockDnrRules', () => {
  it('保留段旧规则整体替换，保留段外规则（如 20001 referer 规则）零触碰', async () => {
    const { updateDynamicRules } = stubDnr([{ id: 20001 }, { id: AD_BLOCK_RULE_ID_BASE }, { id: AD_BLOCK_RULE_ID_BASE + 41 }]);
    await syncAdBlockDnrRules({ siteAdRemoval: { enabled: true } });
    expect(updateDynamicRules).toHaveBeenCalledTimes(1);
    const req = updateDynamicRules.mock.calls[0][0] as { removeRuleIds: number[]; addRules: Array<{ id: number }> };
    expect(req.removeRuleIds.sort((a, b) => a - b)).toEqual([AD_BLOCK_RULE_ID_BASE, AD_BLOCK_RULE_ID_BASE + 41]);
    expect(req.removeRuleIds).not.toContain(20001);
    expect(req.addRules.length).toBeGreaterThan(0);
    for (const rule of req.addRules) {
      expect(rule.id).toBeGreaterThanOrEqual(AD_BLOCK_RULE_ID_BASE);
      expect(rule.id).toBeLessThanOrEqual(AD_BLOCK_RULE_ID_MAX);
    }
  });

  it('主开关关：保留段清空且不加规则', async () => {
    const { updateDynamicRules } = stubDnr([{ id: 20001 }, { id: AD_BLOCK_RULE_ID_BASE }]);
    await syncAdBlockDnrRules({ siteAdRemoval: { enabled: false } });
    const req = updateDynamicRules.mock.calls[0][0] as { removeRuleIds: number[]; addRules: unknown[] };
    expect(req.removeRuleIds).toEqual([AD_BLOCK_RULE_ID_BASE]);
    expect(req.addRules).toEqual([]);
  });

  it('无保留段旧规则时 removeRuleIds 为空数组（合法调用）', async () => {
    const { updateDynamicRules } = stubDnr([]);
    await syncAdBlockDnrRules({ siteAdRemoval: { enabled: true, missavAdDomains: ['only.example'] } });
    const req = updateDynamicRules.mock.calls[0][0] as { removeRuleIds: number[]; addRules: Array<{ id: number; condition: { urlFilter: string } }> };
    expect(req.removeRuleIds).toEqual([]);
    expect(req.addRules).toHaveLength(1);
    expect(req.addRules[0].condition.urlFilter).toBe('||only.example^');
  });

  it('DNR API 缺失（非扩展环境）时静默跳过不抛错', async () => {
    vi.stubGlobal('chrome', {});
    await expect(syncAdBlockDnrRules({ siteAdRemoval: { enabled: true } })).resolves.toBeUndefined();
  });
});

describe('installAdBlockDnr（启动同步 + 设置变更监听）', () => {
  // 监听注册有模块级防重标志，逐例动态重导入拿干净实例
  async function freshInstall(loadSettings: () => Promise<unknown>) {
    vi.resetModules();
    const mod = await import('./adDomainDnr');
    mod.installAdBlockDnr(loadSettings);
    return mod;
  }

  it('监听 settings 变更后按签名重同步：签名相同跳过，生效域变化触发同步', async () => {
    const { updateDynamicRules, storageListeners } = stubDnr([]);
    await freshInstall(async () => ({ siteAdRemoval: { enabled: true } }));
    await vi.waitFor(() => expect(updateDynamicRules).toHaveBeenCalledTimes(1));

    const fire = (oldValue: unknown, newValue: unknown) => {
      for (const fn of storageListeners) fn({ settings: { oldValue, newValue } }, 'local');
    };
    // 无关设置变化（签名一致）→ 不重复同步
    fire({ siteAdRemoval: { enabled: true } }, { siteAdRemoval: { enabled: true, extra: 1 } });
    await Promise.resolve();
    expect(updateDynamicRules).toHaveBeenCalledTimes(1);

    // 域名清单变化 → 重新同步
    fire({ siteAdRemoval: { enabled: true } }, { siteAdRemoval: { enabled: true, missavAdDomains: ['rot.example'] } });
    await vi.waitFor(() => expect(updateDynamicRules).toHaveBeenCalledTimes(2));
    const req = updateDynamicRules.mock.calls[1][0] as { addRules: Array<{ condition: { urlFilter: string } }> };
    expect(req.addRules[0].condition.urlFilter).toBe('||rot.example^');
  });

  it('非 local 区或非 settings 键的变更被忽略', async () => {
    const { updateDynamicRules, storageListeners } = stubDnr([]);
    await freshInstall(async () => ({ siteAdRemoval: { enabled: true } }));
    await vi.waitFor(() => expect(updateDynamicRules).toHaveBeenCalledTimes(1));
    for (const fn of storageListeners) {
      fn({ other: { oldValue: 1, newValue: 2 } }, 'local');
      fn({ settings: { oldValue: {}, newValue: {} } }, 'session');
    }
    await Promise.resolve();
    expect(updateDynamicRules).toHaveBeenCalledTimes(1);
  });

  it('loadSettings 抛错时启动同步吞错不崩服务线程', async () => {
    const { updateDynamicRules } = stubDnr([]);
    await freshInstall(async () => { throw new Error('storage down'); });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(updateDynamicRules).not.toHaveBeenCalled();
  });
});
