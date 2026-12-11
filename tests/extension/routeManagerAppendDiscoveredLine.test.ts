/**
 * @file routeManagerAppendDiscoveredLine.test.ts
 * @description RouteManager.appendDiscoveredLine（scout 零发版域名适配的线路写入口）测试：
 *   追加在末尾不重排、已是线路/写法非法一律不动、origin 归一。
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteManager } from '../../apps/extension/src/features/routeManagement';

interface StoredLine {
  url?: string;
  enabled?: boolean;
  adapted?: boolean;
  description?: string;
}

async function readLines(site: 'javdb' | 'javbus'): Promise<StoredLine[]> {
  const stored = await chrome.storage.local.get('settings');
  const settings = stored.settings as { routes?: Record<string, { alternatives?: StoredLine[] }> } | undefined;
  return settings?.routes?.[site]?.alternatives ?? [];
}

async function seedLines(site: 'javdb' | 'javbus', urls: string[]): Promise<void> {
  const stored = await chrome.storage.local.get('settings');
  const settings = (stored.settings ?? {}) as Record<string, unknown>;
  const routes = { ...((settings.routes as Record<string, unknown>) ?? {}) };
  routes[site] = {
    primary: urls[0],
    alternatives: urls.slice(1).map((url) => ({ url, enabled: true, description: '用户线路', addedAt: 1 })),
  };
  await chrome.storage.local.set({ settings: { ...settings, routes } });
}

describe('RouteManager.appendDiscoveredLine', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('追加上限：新域名加到末尾，已启用且已适配', async () => {
    const added = await RouteManager.getInstance().appendDiscoveredLine('javdb', {
      url: 'http://javdb588.com',
    });

    expect(added).toBe(true);
    expect((await readLines('javdb')).at(-1)).toMatchObject({
      url: 'http://javdb588.com',
      enabled: true,
      adapted: true,
      description: '自动发现线路',
    });
  });

  it('不重排：用户既有线路顺序原样保留，新条目只在最后', async () => {
    await seedLines('javbus', ['https://www.javbus.com', 'https://user-a.casa', 'https://user-b.casa']);

    await RouteManager.getInstance().appendDiscoveredLine('javbus', { url: 'https://javbus.hair' });

    expect((await readLines('javbus')).map((line) => line.url)).toEqual([
      'https://user-a.casa',
      'https://user-b.casa',
      'https://javbus.hair',
    ]);
  });

  it('已是主线路或备用线路 → 不追加、返回 false', async () => {
    await seedLines('javdb', ['https://javdb570.com', 'https://javdb575.com']);

    const asPrimary = await RouteManager.getInstance().appendDiscoveredLine('javdb', {
      url: 'https://javdb570.com',
    });
    const asAlternative = await RouteManager.getInstance().appendDiscoveredLine('javdb', {
      url: 'https://javdb575.com/some/path',
    });

    expect(asPrimary).toBe(false);
    expect(asAlternative).toBe(false);
    expect((await readLines('javdb')).map((line) => line.url)).toEqual([
      'https://javdb575.com',
    ]);
  });

  it('写法非法（空值 / 非 http(s)）→ 不写存储、返回 false', async () => {
    const manager = RouteManager.getInstance();

    expect(await manager.appendDiscoveredLine('javdb', { url: '' })).toBe(false);
    expect(await manager.appendDiscoveredLine('javdb', { url: 'not a url' })).toBe(false);
    expect(await manager.appendDiscoveredLine('javdb', { url: 'ftp://javdb588.com' })).toBe(false);
    expect(await readLines('javdb')).toEqual([]);
  });

  it('带路径/查询串的地址归一为 origin', async () => {
    await RouteManager.getInstance().appendDiscoveredLine('javbus', {
      url: 'https://dmmsee.casa/v/abc?x=1',
      description: '横幅发现',
    });

    expect((await readLines('javbus')).at(-1)).toMatchObject({
      url: 'https://dmmsee.casa',
      description: '横幅发现',
    });
  });
});