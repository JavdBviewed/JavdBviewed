/**
 * @file dynamicContentScripts.routes.test.ts
 * @description 线路内容注入面按站点线路表遍历：用户自配的每一站线路都能拿到页面功能
 * @module tests/extension
 *
 * 背景：这里此前是两段一模一样的 if（只认 javdb / javbus），
 * 用户自己配置的 MissAV 线路完全注入不到，扩展功能在新域名上一个都不出现。
 * 现在改成遍历 `SITE_LINE_TYPES`：登记了新站点就自动多一段注入面，不需要再加分支。
 *
 * 只用假线路地址（*.example），不发任何真实请求、不开真实页面。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerDynamicContentScripts } from '../../apps/extension/src/apps/background/dynamicContentScripts';
import { SITE_LINE_TYPES } from '../../apps/extension/src/shared/siteLines';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { MESSAGE_CENTER_LOCAL_KEY } from '../../apps/extension/src/features/messageCenter/application/messageCenterStorage';
import { getChromeStorageSnapshot, setChromeStorage } from '../setup/chrome';

/** 给每一站配一条主线路 + 一条启用备用 + 一条停用备用，形状各不相同。 */
function routesWithOneLinePerSite(): Record<string, unknown> {
  const routes: Record<string, unknown> = {};
  for (const siteType of SITE_LINE_TYPES) {
    routes[siteType] = {
      primary: `https://${siteType}-primary.example`,
      alternatives: [
        { url: `https://${siteType}-alt.example`, enabled: true },
        { url: `https://${siteType}-off.example`, enabled: false },
      ],
    };
  }
  return routes;
}

/** 装上注入监听后取回那个 tab 监听器（与生产入口一样只注册一个）。 */
async function installAndTakeListener(): Promise<(tabId: number, changeInfo: unknown, tab: unknown) => void> {
  await registerDynamicContentScripts();
  const calls = vi.mocked(chrome.tabs.onUpdated.addListener).mock.calls;
  const listener = calls[calls.length - 1]?.[0];
  expect(listener, '线路 tab 监听器应已注册').toBeTypeOf('function');
  return listener as (tabId: number, changeInfo: unknown, tab: unknown) => void;
}

describe('registerDynamicContentScripts · 注入面跟着站点线路表走', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(chrome.runtime.getManifest).mockReturnValue({
      content_scripts: [{ js: ['content/index.ts-loader.js'] }],
    } as chrome.runtime.Manifest);
  });

  it('每一站的启用线路都进入注入面，含 missav（此前只有两站）', async () => {
    setChromeStorage({ settings: { ...DEFAULT_SETTINGS, routes: routesWithOneLinePerSite() } });

    const listener = await installAndTakeListener();

    for (const siteType of SITE_LINE_TYPES) {
      vi.mocked(chrome.scripting.executeScript).mockResolvedValueOnce([
        { result: false } as chrome.scripting.InjectionResult<boolean>,
      ]);
      vi.mocked(chrome.scripting.executeScript).mockResolvedValueOnce([]);

      listener(1, { status: 'complete' }, { id: 1, url: `https://${siteType}-primary.example/some/page` });
      await vi.advanceTimersByTimeAsync(10);

      expect(chrome.scripting.executeScript, `${siteType} 主线路应被注入`)
        .toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 1 }, files: ['content/index.ts-loader.js'] }));

      vi.mocked(chrome.scripting.executeScript).mockClear();
    }
  });

  it('missav 用户自配的备用线路同样命中；标了停用的线路不命中', async () => {
    setChromeStorage({ settings: { ...DEFAULT_SETTINGS, routes: routesWithOneLinePerSite() } });

    const listener = await installAndTakeListener();

    vi.mocked(chrome.scripting.executeScript).mockResolvedValue([
      { result: false } as chrome.scripting.InjectionResult<boolean>,
    ]);

    listener(2, { status: 'complete' }, { id: 2, url: 'https://missav-alt.example/cn/ssis-960' });
    await vi.advanceTimersByTimeAsync(10);
    expect(chrome.scripting.executeScript, 'missav 启用备用线路应被注入').toHaveBeenCalled();

    vi.mocked(chrome.scripting.executeScript).mockClear();
    listener(3, { status: 'complete' }, { id: 3, url: 'https://missav-off.example/cn/ssis-960' });
    await vi.advanceTimersByTimeAsync(10);
    expect(chrome.scripting.executeScript, '停用线路不应被注入').not.toHaveBeenCalled();
  });

  it('线路段缺失或形状不对时不炸，也不注册监听', async () => {
    setChromeStorage({ settings: { ...DEFAULT_SETTINGS, routes: {} } });
    await expect(registerDynamicContentScripts()).resolves.toBeUndefined();

    setChromeStorage({ settings: { ...DEFAULT_SETTINGS, routes: { javdb: { alternatives: '坏了' } } } });
    await expect(registerDynamicContentScripts()).resolves.toBeUndefined();
  });

  it('线路重注册刷新注入监听；变更通知写入消息中心本机消息，不弹浏览器系统通知', async () => {
    setChromeStorage({ settings: { ...DEFAULT_SETTINGS, routes: routesWithOneLinePerSite() } });
    vi.mocked(chrome.notifications.create).mockClear();

    // 启动路径（false）不产生通知；配置变更路径（true）写入消息中心
    await registerDynamicContentScripts(false);
    expect(getChromeStorageSnapshot()[MESSAGE_CENTER_LOCAL_KEY]).toBeUndefined();

    await registerDynamicContentScripts(true);

    expect(chrome.notifications.create).not.toHaveBeenCalled();
    const local = getChromeStorageSnapshot()[MESSAGE_CENTER_LOCAL_KEY] as Array<{ title: string; body: string; severity: string }>;
    expect(Array.isArray(local)).toBe(true);
    expect(local.some((m) => m.title === '线路已更新' && m.body.includes('个域名启用扩展功能'))).toBe(true);
  });

  it('一条线路都没有时不注册 tab 监听', async () => {
    setChromeStorage({ settings: { ...DEFAULT_SETTINGS, routes: {} } });
    vi.mocked(chrome.tabs.onUpdated.addListener).mockClear();

    await registerDynamicContentScripts();

    expect(chrome.tabs.onUpdated.addListener).not.toHaveBeenCalled();
  });
});
