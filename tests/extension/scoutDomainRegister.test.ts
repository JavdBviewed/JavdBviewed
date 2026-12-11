/**
 * @file scoutDomainRegister.test.ts
 * @description scout 后台接线测试（12-11-scout-domain-adapt）：
 *   INJECT 注入主链并持久注册、静态清单域名不重复注入、伪造来源不注入、
 *   DOMAINS 过滤与落库、启动重注册。
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  handleScoutDomains,
  handleScoutInject,
  registerScoutDomainsOnStartup,
  SCOUT_DOMAINS_STORAGE_KEY,
} from '../../apps/extension/src/apps/background/scoutDomainRegister';

interface InjectResponse {
  success: boolean;
  domain?: string;
  registered?: boolean;
  skipped?: string;
  error?: string;
}

interface DomainsResponse {
  success: boolean;
  registered: string[];
  skipped: string[];
  error?: string;
}

function callInject(message: { host?: string }, sender: chrome.runtime.MessageSender): Promise<InjectResponse> {
  return new Promise((resolve) => {
    const async = handleScoutInject(message, sender, resolve);
    expect(async).toBe(true);
  });
}

function callDomains(domains: string[]): Promise<DomainsResponse> {
  return new Promise((resolve) => {
    const async = handleScoutDomains({ domains }, resolve);
    expect(async).toBe(true);
  });
}

function senderFor(url: string, tabId = 7): chrome.runtime.MessageSender {
  return { tab: { id: tabId, url } as chrome.tabs.Tab } as chrome.runtime.MessageSender;
}

async function storedDomains(): Promise<string[]> {
  const stored = await chrome.storage.local.get(SCOUT_DOMAINS_STORAGE_KEY);
  const state = stored[SCOUT_DOMAINS_STORAGE_KEY] as { domains: string[]; updatedAt: number } | undefined;
  return state?.domains ?? [];
}

describe('scout 域名适配后台', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('INJECT：未在静态清单的 javdb 镜像 → 注入主链 + 持久注册 + 落库', async () => {
    const response = await callInject({ host: 'javdb588.com' }, senderFor('http://javdb588.com/v/abc'));

    expect(response).toMatchObject({ success: true, domain: 'javdb588.com', registered: true });
    // 主链 js 取自 manifest 里含 index 的 content_script
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7 },
      files: ['content/index.ts'],
    });
    const registered = await chrome.scripting.getRegisteredContentScripts();
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({
      id: 'scout-domain-javdb588.com',
      matches: ['*://javdb588.com/*', '*://*.javdb588.com/*'],
      js: ['content/index.ts'],
      runAt: 'document_end',
      persistAcrossSessions: true,
    });
    await expect(storedDomains()).resolves.toEqual(['javdb588.com']);
  });

  it('INJECT：静态清单已覆盖（javdb570.com / javbus.com）→ 不注入、不注册', async () => {
    await expect(callInject({ host: 'javdb570.com' }, senderFor('https://javdb570.com/')))
      .resolves.toMatchObject({ success: true, domain: 'javdb570.com', registered: false, skipped: 'static-manifest' });
    await expect(callInject({ host: 'javbus.com' }, senderFor('https://www.javbus.com/')))
      .resolves.toMatchObject({ success: true, domain: 'javbus.com', registered: false, skipped: 'static-manifest' });

    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(chrome.scripting.registerContentScripts).not.toHaveBeenCalled();
  });

  it('INJECT：来源页面不是规则 A/B 命中域（消息自报 host 不作数）→ 拒绝', async () => {
    const response = await callInject({ host: 'javdb588.com' }, senderFor('https://example.com/'));

    expect(response).toMatchObject({ success: false, skipped: 'not-scout-host' });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(chrome.scripting.registerContentScripts).not.toHaveBeenCalled();
  });

  it('INJECT：无标签页（sender.tab 缺失）→ 不注入也不注册', async () => {
    const response = await callInject({ host: 'javdb588.com' }, {
      url: 'http://javdb588.com/',
    } as chrome.runtime.MessageSender);

    expect(response).toMatchObject({ success: false, skipped: 'no-tab' });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('DOMAINS：横幅域名只注册规则内域名，静态覆盖与普通站点进跳过表', async () => {
    const response = await callDomains(['javbus.hair', 'dmmsee.casa', 'business.com', 'javbus.com', 'javbus.hair']);

    expect(response.success).toBe(true);
    expect(response.registered).toEqual(['javbus.hair', 'dmmsee.casa']);
    expect(response.skipped).toEqual(['business.com', 'javbus.com']);

    const registered = await chrome.scripting.getRegisteredContentScripts();
    expect(registered.map((script) => script.id)).toEqual([
      'scout-domain-javbus.hair',
      'scout-domain-dmmsee.casa',
    ]);
    expect(registered[0]?.matches).toEqual(['*://javbus.hair/*', '*://*.javbus.hair/*']);
    await expect(storedDomains()).resolves.toEqual(['dmmsee.casa', 'javbus.hair']);
  });

  it('DOMAINS：同一份名单重复送达走更新而非重复注册', async () => {
    await callDomains(['javbus.hair']);
    await callDomains(['javbus.hair']);

    expect(chrome.scripting.registerContentScripts).toHaveBeenCalledTimes(1);
    expect(chrome.scripting.updateContentScripts).toHaveBeenCalledTimes(1);
    await expect(storedDomains()).resolves.toEqual(['javbus.hair']);
  });

  it('启动重注册：已持久化域名重新注册，静态清单追上的域名从清单里摘掉', async () => {
    await chrome.storage.local.set({
      [SCOUT_DOMAINS_STORAGE_KEY]: { domains: ['javbus.hair', 'javdb570.com'], updatedAt: 1 },
    });

    await registerScoutDomainsOnStartup();

    const registered = await chrome.scripting.getRegisteredContentScripts();
    expect(registered.map((script) => script.id)).toEqual(['scout-domain-javbus.hair']);
    await expect(storedDomains()).resolves.toEqual(['javbus.hair']);
  });

  it('启动重注册：无持久化域名时不动手', async () => {
    await registerScoutDomainsOnStartup();

    expect(chrome.scripting.registerContentScripts).not.toHaveBeenCalled();
    expect(chrome.scripting.updateContentScripts).not.toHaveBeenCalled();
  });
});