/**
 * @file defaultRoutesStoredUnchanged.test.ts
 * @description 默认线路收口后的存量保护：存储里已有线路配置时读出来逐字节不变，缺项只在读视图补，不回写存储
 * @module tests/extension
 *
 * 为什么单独一条用例（12-04）：本轮把三站的出厂默认线路/内置域名从三套抄本收成一处派生，
 * 硬约束是「绝不改用户已存的线路」——改的只能是"默认值从哪来"。这条锁住读路径：
 * `getSettings()` 是设置页与后台线路管理器共用的读取入口，默认线路只以
 * `DEFAULT_SETTINGS.routes` 的顶层兜底参与合并，用户存过就不再被默认值覆盖。
 * 全部使用假域名，不发任何真实请求。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { createDefaultRouteSettings } from '../../apps/extension/src/features/routeManagement/defaultRoutes';
import { SITE_LINE_TYPES, SITE_LINE_TYPE_META } from '../../apps/extension/src/shared/siteLines';
import { mapSettingsToNetworkTestForm } from '../../apps/extension/src/apps/dashboard/pages/settings/networkTest/networkTestSettingsModel';
import { getChromeStorageSnapshot, setChromeStorage } from '../setup/chrome';

/** 按键名排序的序列化：做「逐字节不变」的比较，不受对象键顺序影响 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 一份"用户已经配好"的线路（假域名）：含停用的、关掉适配的、用户自己起的说明 */
function storedUserRoutes(): Record<string, unknown> {
  return {
    javdb: {
      primary: 'https://mirror-user.example',
      primaryAdapted: false,
      preferredUrl: 'https://alt-user.example',
      updatedAt: 1760000000000,
      alternatives: [
        { url: 'https://alt-user.example', enabled: false, adapted: true, description: '我自己加的', addedAt: 1750000000001 },
        { url: 'https://javdb570.com', enabled: true, adapted: false, description: '被我关掉适配的出厂域', addedAt: 1750000000002 },
      ],
    },
    javbus: {
      primary: 'https://bus-user.example',
      alternatives: [
        { url: 'https://www.seejav.cyou', enabled: true, description: '留着的那条', addedAt: 1750000000003 },
      ],
    },
    missav: {
      primary: 'https://missav.ws',
      alternatives: [],
    },
  };
}

describe('默认线路收口后的存量保护', () => {
  beforeEach(() => {
    setChromeStorage({});
  });

  it('存储里已有线路时，读出来逐字节不变，也不回写存储', async () => {
    const stored = storedUserRoutes();
    setChromeStorage({ settings: { routes: stored } });
    const setSpy = vi.spyOn(chrome.storage.local, 'set');
    const rawSpy = vi.spyOn(chrome.storage.local, 'remove');

    const settings = await getSettings();

    expect(canonical(settings.routes), '整段线路').toBe(canonical(stored));
    for (const siteType of SITE_LINE_TYPES) {
      expect(canonical((settings.routes as Record<string, unknown>)[siteType]), siteType)
        .toBe(canonical((stored as Record<string, unknown>)[siteType]));
    }
    // 出厂默认一条都没混进来：JavDB 仍是用户自己那两条，JavBus 仍是用户留着的那一条
    expect((settings.routes as any).javdb.alternatives).toHaveLength(2);
    expect((settings.routes as any).javbus.alternatives).toHaveLength(1);
    // 读路径零写入
    expect(setSpy).not.toHaveBeenCalled();
    expect(rawSpy).not.toHaveBeenCalled();
    expect(canonical(getChromeStorageSnapshot().settings.routes)).toBe(canonical(stored));
  });

  it('线路管理页读存量时同样原样呈现（默认值不参与已有站点段）', async () => {
    const stored = storedUserRoutes();
    setChromeStorage({ settings: { routes: stored } });
    const form = mapSettingsToNetworkTestForm(await getSettings());

    expect(canonical(form.routes.javdb)).toBe(canonical(stored.javdb));
    expect(form.routes.javdb.primary).toBe('https://mirror-user.example');
    expect(form.routes.javdb.alternatives[1].adapted).toBe(false);
    expect(canonical(form.routes.javbus)).toBe(canonical(stored.javbus));
    expect(form.routes.missav.alternatives).toEqual([]);
    // 存储没被动过
    expect(canonical(getChromeStorageSnapshot().settings.routes)).toBe(canonical(stored));
  });

  it('只有缺项才用派生默认填，且补出来的值来自站点表而不是抄本', async () => {
    // 老数据只有 JavDB 一段（遗留面板就是这种形状），JavBus / MissAV 段缺失
    const javdbOnly = { javdb: (storedUserRoutes().javdb as Record<string, unknown>) };
    setChromeStorage({ settings: { routes: javdbOnly } });
    const settings = await getSettings();

    // 读路径本身不替用户补站点段：缺的就是没有
    expect((settings.routes as Record<string, unknown>).javbus).toBeUndefined();

    // 补默认发生在读视图：缺的那两站按站点表派生填上
    const form = mapSettingsToNetworkTestForm(settings);
    expect(canonical(form.routes.javdb), '已有站点段原样').toBe(canonical(javdbOnly.javdb));
    for (const siteType of ['javbus', 'missav'] as const) {
      expect(
        form.routes[siteType].alternatives.map((r) => `${r.url}|${r.description}`),
        siteType,
      ).toEqual(SITE_LINE_TYPE_META[siteType].defaultAlternatives.map((l) => `${l.url}|${l.description}`));
    }
    // 补默认只发生在内存表单里，存储仍然只有那一段
    expect(Object.keys(getChromeStorageSnapshot().settings.routes)).toEqual(['javdb']);
  });

  it('空存储时的出厂线路等于站点表派生值（DEFAULT_SETTINGS 不再自带抄本）', async () => {
    setChromeStorage({ settings: {} });
    const settings = await getSettings();
    const factory = createDefaultRouteSettings(0);

    for (const siteType of SITE_LINE_TYPES) {
      const block = (settings.routes as Record<string, any>)[siteType];
      expect(block.primary, siteType).toBe(SITE_LINE_TYPE_META[siteType].defaultPrimary);
      expect(
        block.alternatives.map((r: any) => `${r.url}|${r.description}|${r.enabled}`),
        siteType,
      ).toEqual(factory[siteType].alternatives.map((r) => `${r.url}|${r.description}|${r.enabled}`));
    }
  });
});
