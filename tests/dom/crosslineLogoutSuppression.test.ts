/**
 * @file crosslineLogoutSuppression.test.ts
 * @description 可信退出投递链回归：内容入口同步段取证 → 后台写出带 reason:'logout' 的 24 小时抑制 →
 *              自动展开与自动桥都停手、手动同步仍可恢复；顺带锁住每会话一次与跨目标 10 分钟间隔。
 * @module tests/dom
 */
// @vitest-environment-options {"url": "https://javdb575.com/users/profile"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrosslineLoginState, CrosslinePageContext } from '../../apps/extension/src/shared/protocols/crosslineSession';
import { CROSSLINE_DISMISS_MS, CROSSLINE_GLOBAL_INTERVAL_MS, CROSSLINE_SUPPRESSION_KEY } from '../../apps/extension/src/features/routeManagement/crosslinePromptPolicy';
import { readCrosslineStorage } from '../../apps/extension/src/features/routeManagement/crosslineSessionGuards';
import { createCrosslinePromptService } from '../../apps/extension/src/features/routeManagement/crosslinePromptService';
import { handleCrosslinePromptMessage } from '../../apps/extension/src/apps/background/crosslinePromptMessageHandler';
import { bridgeJavdbSessionCookie } from '../../apps/extension/src/features/routeManagement/crosslineCookieBridge';
import {
  captureCrosslineLogout,
  installCrosslineLogoutEvidence,
} from '../../apps/extension/src/apps/content/crosslineLogoutEvidence';
import { installCrosslineLoginPrompt } from '../../apps/extension/src/apps/content/crosslineLoginPrompt';

/** 可变夹具：模块图只在 collect 阶段装载一次，用例之间只换内容。 */
const harness = vi.hoisted(() => ({
  local: new Map<string, unknown>(),
  session: new Map<string, unknown>(),
  now: 2_000_000_000_000,
  states: {} as Record<string, CrosslineLoginState>,
  signatures: {} as Record<string, string>,
  copies: 0,
  /** 内容脚本投递给后台的消息链，用例末尾统一等待。 */
  deliveries: [] as Promise<unknown>[],
}));

// 内容入口的配置读口在本用例里挂住不放行，用来证明退出取证不依赖配置与站点分块。
vi.mock('../../apps/extension/src/utils/storage', () => ({
  getSettings: () => new Promise<never>(() => {}),
  getValue: () => new Promise<never>(() => {}),
}));

// 后台的浏览器适配（真站点验证、cookie 读写）在本用例里换成可注入替身；抑制键仍走真实存储读写。
vi.mock('../../apps/extension/src/features/routeManagement/crosslinePromptBrowser', async () => {
  const guards = await import('../../apps/extension/src/features/routeManagement/crosslineSessionGuards');
  const { createCrosslinePromptService } = await import('../../apps/extension/src/features/routeManagement/crosslinePromptService');
  const service = createCrosslinePromptService({
    now: () => harness.now,
    id: (() => {
      let index = 0;
      return (): string => {
        index += 1;
        return `offer-${index}`;
      };
    })(),
    enabled: async () => true,
    hosts: async () => Object.keys(harness.states),
    current: async () => true,
    snapshot: async (_context: CrosslinePageContext, host: string) => harness.signatures[host] ?? '',
    verify: async (_context: CrosslinePageContext, host: string) => harness.states[host] ?? 'unknown',
    read: (area: 'local' | 'session', key: string) => guards.readCrosslineStorage(area, key),
    write: (area: 'local' | 'session', key: string, value: unknown) => guards.writeCrosslineStorage(area, key, value),
    copy: async () => {
      harness.copies += 1;
      harness.signatures['javdb575.com'] = 'copied-session';
      return 'authenticated';
    },
  });
  return {
    crosslinePromptService: service,
    getCrosslineCookieStores: async () => [{ id: '0', tabIds: [7] }],
    isCrosslinePageCurrent: async () => true,
    verifyCrosslineAccount: async (_context: CrosslinePageContext, host: string) => harness.states[host] ?? 'unknown',
    crosslineCookieSnapshot: async (_context: CrosslinePageContext, host: string) => harness.signatures[host] ?? '',
  };
});

const TARGET_ORIGIN = 'https://javdb575.com';
const sender = { id: 'test-runtime', frameId: 0, documentId: 'document', origin: TARGET_ORIGIN, url: `${TARGET_ORIGIN}/`, tab: { id: 7 } } as chrome.runtime.MessageSender;
const context: CrosslinePageContext = { tabId: 7, documentId: 'document', origin: TARGET_ORIGIN, targetHost: 'javdb575.com', storeId: '0', incognito: false };

function sessionCookie(domain: string, value: string): chrome.cookies.Cookie {
  return { domain, name: '_jdb_session', value, path: '/', secure: true, httpOnly: true,
    hostOnly: false, session: true, sameSite: 'lax', storeId: '0' } as chrome.cookies.Cookie;
}

type Jar = chrome.cookies.Cookie[];

/** 线路设置与浏览器存储的最小替身：抑制键的读写、cookie 域匹配都走真实实现。 */
function stubStorage(jar: Jar): { writes: Record<string, number> } {
  const writes: Record<string, number> = { 'javdb575.com': 0, 'javdb570.com': 0 };
  const readArea = (area: Map<string, unknown>) => vi.fn((key: string, callback: (data: Record<string, unknown>) => void) => {
    const hit = area.get(key);
    callback(hit === undefined ? {} : { [key]: hit });
  }) as unknown as typeof chrome.storage.local.get;
  const writeArea = (area: Map<string, unknown>) => vi.fn((payload: Record<string, unknown>, callback?: () => void) => {
    for (const [key, value] of Object.entries(payload)) area.set(key, structuredClone(value));
    callback?.();
  }) as unknown as typeof chrome.storage.local.set;
  chrome.storage.local.get = readArea(harness.local);
  chrome.storage.local.set = writeArea(harness.local);
  chrome.storage.session = { get: readArea(harness.session), set: writeArea(harness.session) } as unknown as typeof chrome.storage.session;
  chrome.cookies = {
    getAllCookieStores: (callback: (stores: chrome.cookies.CookieStore[]) => void) => callback([{ id: '0', tabIds: [7] }]),
    getAll: vi.fn((filter: chrome.cookies.GetAllDetails, callback: (cookies: Jar) => void) => {
      const host = filter.url ? new URL(filter.url).hostname : '';
      callback(jar.filter(cookie => cookie.storeId === (filter.storeId ?? '0')
        && (!host || host === cookie.domain.replace(/^\./, '') || (cookie.domain.startsWith('.') && host.endsWith(cookie.domain)))));
    }) as unknown as typeof chrome.cookies.getAll,
    set: vi.fn((details: chrome.cookies.SetDetails, callback?: (cookie: chrome.cookies.Cookie | null) => void) => {
      const host = (details.domain ?? '').replace(/^\./, '');
      if (host in writes) writes[host] += 1;
      const written = { ...sessionCookie(details.domain ?? host, details.value ?? ''), name: details.name ?? '' };
      jar.push(written);
      callback?.(written);
    }) as unknown as typeof chrome.cookies.set,
    remove: vi.fn((_details: chrome.cookies.Details, callback?: (details: null) => void) => { callback?.(null); }) as unknown as typeof chrome.cookies.remove,
    onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
  } as unknown as typeof chrome.cookies;
  return { writes };
}

function logoutAnchor(): HTMLElement {
  const anchor = document.querySelector<HTMLAnchorElement>('a[href="/logout"]');
  if (!(anchor instanceof HTMLElement)) throw new Error('用例缺少站点退出控件');
  return anchor;
}

/** 等完本轮内容脚本投递给后台的全部消息，避免用定时器猜时序。 */
async function settleDeliveries(): Promise<void> {
  while (harness.deliveries.length) await Promise.all(harness.deliveries.splice(0));
}

async function suppressionItems(): Promise<Record<string, { until: number; reason: string }>> {
  const stored = await readCrosslineStorage('local', CROSSLINE_SUPPRESSION_KEY);
  return (stored ?? {}) as Record<string, { until: number; reason: string }>;
}

let detachEvidence: (() => void) | undefined;

/** 只看退出投递，别把提示自己的状态查询算进来。 */
function logoutDeliveries(): unknown[][] {
  const spy = chrome.runtime.sendMessage as unknown as { mock?: { calls: unknown[][] } };
  return (spy.mock?.calls ?? []).filter(call => (call[0] as { type?: string } | undefined)?.type === 'JAVDB_CROSSLINE_PAGE:LOGOUT');
}

beforeEach(() => {
  harness.local = new Map<string, unknown>([['settings', { routes: { javdb: {
    primary: 'https://javdb.com',
    alternatives: [{ url: 'https://javdb575.com', enabled: true }, { url: 'https://javdb570.com', enabled: true }],
  } } }]]);
  harness.session = new Map<string, unknown>();
  harness.now = 2_000_000_000_000;
  harness.copies = 0;
  harness.deliveries = [];
  harness.states = { 'javdb.com': 'authenticated', 'javdb575.com': 'anonymous', 'javdb570.com': 'anonymous' };
  harness.signatures = { 'javdb.com': 'source-session', 'javdb575.com': 'target-guest', 'javdb570.com': '' };
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'test-runtime',
      lastError: undefined,
      // 内容脚本的投递真的走一遍运行时消息，再进后台处理器，不断在中间伪造。
      sendMessage: vi.fn((message: Record<string, unknown>, callback?: (reply: unknown) => void) => {
        const task = handleCrosslinePromptMessage(message, sender).then(
          reply => callback?.(reply),
          () => callback?.({ success: false }),
        );
        harness.deliveries.push(task);
      }),
    },
    storage: { local: { get: vi.fn(), set: vi.fn() }, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
    tabs: { get: vi.fn(async () => ({ id: 7, url: TARGET_ORIGIN, incognito: false })) },
  });
  document.body.innerHTML = '<nav id="navbar-menu-user"><div class="navbar-end">'
    + '<a href="/users/profile">测试账号</a><a href="/logout">退出登录</a></div></nav>';
});

afterEach(() => {
  detachEvidence?.();
  detachEvidence = undefined;
  vi.unstubAllGlobals();
});

describe('可信退出的取证与抑制', () => {
  it('内容入口在配置读口未放行时就把退出捕获挂到文档上', async () => {
    stubStorage([sessionCookie('javdb.com', 'source-session')]);
    const attached: Array<{ type: string; capture: boolean }> = [];
    const original = document.addEventListener.bind(document);
    const spy = vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      attached.push({ type: String(type), capture: options === true || (typeof options === 'object' && options !== null && options.capture === true) });
      original(type as string, listener as EventListenerOrEventListenerObject, options);
    });
    const { onExecute } = await import('../../apps/extension/src/apps/content/bootstrap');
    const pending = onExecute();
    spy.mockRestore();
    // 配置的读口一次都没放行、站点业务分块一次都没到位，捕获阶段的退出取证也必须已经在文档上。
    expect(attached.filter(entry => entry.capture).map(entry => entry.type).sort()).toEqual(['click', 'submit']);
    expect(vi.mocked(chrome.storage.local.get)).not.toHaveBeenCalled();
    detachEvidence = installCrosslineLogoutEvidence({ origin: TARGET_ORIGIN });
    void pending;
  });

  it('可信退出写入带 logout 原因的 24 小时抑制，并拒绝自动展开', async () => {
    stubStorage([sessionCookie('javdb.com', 'source-session')]);
    detachEvidence = installCrosslineLogoutEvidence({ origin: TARGET_ORIGIN });
    const anchor = logoutAnchor();

    // 合成点击不是用户退出：既不许写抑制，也不许撤销界面。
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await settleDeliveries();
    expect(await suppressionItems()).toEqual({});

    captureCrosslineLogout({ isTrusted: true, target: anchor }, TARGET_ORIGIN);
    await settleDeliveries();
    const items = await suppressionItems();
    // 24 小时是契约值，写死字面量，谁把窗口改短这里先红。
    expect(CROSSLINE_DISMISS_MS).toBe(24 * 60 * 60 * 1000);
    expect(items).toEqual({ '0:javdb575.com': { reason: 'logout', until: harness.now + 86_400_000 } });

    // 同一文档再点一次退出不再刷新窗口，抑制时长保持满 24 小时。
    harness.now += 60_000;
    captureCrosslineLogout({ isTrusted: true, target: anchor }, TARGET_ORIGIN);
    await settleDeliveries();
    expect((await suppressionItems())['0:javdb575.com']).toEqual({ reason: 'logout', until: 2_000_000_000_000 + 86_400_000 });

    const reply = await handleCrosslinePromptMessage({ type: 'JAVDB_CROSSLINE_PAGE:STATUS' }, sender);
    expect(reply.success).toBe(true);
    expect(reply.status?.sources).toEqual([{ host: 'javdb.com' }]);
    const claim = await handleCrosslinePromptMessage({ type: 'JAVDB_CROSSLINE_PAGE:CLAIM', offerId: reply.status?.offerId ?? '' }, sender);
    expect(claim).toEqual({ success: true, show: false });
  });

  it('可信退出当场撤销提示界面，并让入口取证继续为后续文档服务', async () => {
    stubStorage([sessionCookie('javdb.com', 'source-session')]);
    detachEvidence = installCrosslineLogoutEvidence({ origin: TARGET_ORIGIN });
    // 匿名菜单里同时留着站点自己的退出入口：这正是「提示还在页面上、用户转身点了退出」的形状。
    document.body.innerHTML = '<nav id="navbar-menu-user"><div class="navbar-end">'
      + '<a href="/login">登录</a><a href="/logout">退出登录</a></div></nav>';
    const disposePrompt = installCrosslineLoginPrompt({ origin: TARGET_ORIGIN });
    await vi.waitFor(() => expect(document.querySelectorAll('.javdb-ext-crossline')).toHaveLength(1));
    expect(document.querySelector<HTMLElement>('.javdb-ext-crossline-panel')?.hidden).toBe(true);

    captureCrosslineLogout({ isTrusted: true, target: logoutAnchor() }, TARGET_ORIGIN);
    await settleDeliveries();
    expect(document.querySelector('.javdb-ext-crossline'), '退出后不得把同步登录入口留在页面上').toBeNull();
    expect(await suppressionItems()).toEqual({ '0:javdb575.com': { reason: 'logout', until: harness.now + 86_400_000 } });
    disposePrompt();
    // 取证窗口不属于提示的生命周期：提示撤销后，同页再点退出仍然只投递一次。
    captureCrosslineLogout({ isTrusted: true, target: logoutAnchor() }, TARGET_ORIGIN);
    await settleDeliveries();
    expect(logoutDeliveries(), '同一文档的退出只投递一次').toHaveLength(1);
  });

  it('退出抑制只拦自动展开，手动同步登录态仍可恢复', async () => {
    stubStorage([sessionCookie('javdb.com', 'source-session')]);
    detachEvidence = installCrosslineLogoutEvidence({ origin: TARGET_ORIGIN });
    captureCrosslineLogout({ isTrusted: true, target: logoutAnchor() }, TARGET_ORIGIN);
    await settleDeliveries();

    const reply = await handleCrosslinePromptMessage({ type: 'JAVDB_CROSSLINE_PAGE:STATUS' }, sender);
    const offerId = reply.status?.offerId ?? '';
    expect(offerId).not.toBe('');
    expect(await handleCrosslinePromptMessage({ type: 'JAVDB_CROSSLINE_PAGE:CLAIM', offerId }, sender)).toMatchObject({ show: false });
    const copied = await handleCrosslinePromptMessage({ type: 'JAVDB_CROSSLINE_PAGE:COPY', offerId, sourceHost: 'javdb.com' }, sender);
    expect(copied).toEqual({ success: true, outcome: 'authenticated' });
    expect(harness.copies).toBe(1);
  });

  it('自动桥不得把已退出的目标线路补回，其它线路照常同步', async () => {
    const jar: Jar = [sessionCookie('javdb.com', 'source-session')];
    const { writes } = stubStorage(jar);
    detachEvidence = installCrosslineLogoutEvidence({ origin: TARGET_ORIGIN });
    captureCrosslineLogout({ isTrusted: true, target: logoutAnchor() }, TARGET_ORIGIN);
    await settleDeliveries();

    await bridgeJavdbSessionCookie(jar[0]);
    expect(writes['javdb575.com'], '退出后的目标线路不得被自动桥补回').toBe(0);
    expect(writes['javdb570.com'], '同一次退出只抑制本次目标线路').toBe(1);
  });

  it('外站退出控件与非常规线路形态都不取证', async () => {
    stubStorage([sessionCookie('javdb.com', 'source-session')]);
    detachEvidence = installCrosslineLogoutEvidence({ origin: TARGET_ORIGIN });
    document.body.innerHTML = '<nav id="navbar-menu-user"><div class="navbar-end">'
      + '<a id="outside" href="https://evil.example/logout">退出登录</a>'
      + '<a id="deep" href="https://javdb575.com:8443/logout">退出登录</a>'
      + '<a id="profile" href="/users/profile">个人页</a></div></nav>';
    for (const id of ['outside', 'deep', 'profile']) {
      const control = document.getElementById(id);
      if (!(control instanceof HTMLElement)) throw new Error(`缺少测试控件 ${id}`);
      captureCrosslineLogout({ isTrusted: true, target: control }, TARGET_ORIGIN);
    }
    await settleDeliveries();
    expect(await suppressionItems(), '外站、带端口写法与个人页都不是本站可信退出').toEqual({});
    expect(logoutDeliveries(), '非本站可信退出不得投递').toHaveLength(0);
  });
});

describe('自动展开的每会话一次与跨目标间隔', () => {
  it('同目标每浏览器会话只自动展开一次，跨目标满 10 分钟才再展开', async () => {
    stubStorage([sessionCookie('javdb.com', 'source-session')]);
    const deps = {
      now: () => harness.now,
      id: (() => {
        let index = 0;
        return (): string => {
          index += 1;
          return `interval-${index}`;
        };
      })(),
      enabled: async () => true,
      hosts: async () => ['javdb.com', 'javdb575.com', 'javdb580.com'],
      current: async () => true,
      snapshot: async (_context: CrosslinePageContext, host: string) => (host === 'javdb.com' ? 'source-session' : 'guest'),
      verify: async (_context: CrosslinePageContext, host: string): Promise<CrosslineLoginState> =>
        (host === 'javdb.com' ? 'authenticated' : 'anonymous'),
      read: (area: 'local' | 'session', key: string) => readCrosslineStorage(area, key),
      write: async (area: 'local' | 'session', key: string, value: unknown) => {
        await (area === 'local'
          ? new Promise<void>(resolve => { chrome.storage.local.set({ [key]: value }, () => resolve()); })
          : new Promise<void>(resolve => { (chrome.storage.session as typeof chrome.storage.local).set({ [key]: value }, () => resolve()); }));
      },
      copy: async () => 'authenticated' as const,
    };
    const service = createCrosslinePromptService(deps);
    const first = await service.status(context);
    expect(await service.claim(context, first.offerId ?? '')).toBe(true);
    // 同一浏览器会话里换一份文档也不得再自动展开同一目标（每会话一次）。
    const second = await service.status({ ...context, documentId: 'other-document' });
    expect(await service.claim({ ...context, documentId: 'other-document' }, second.offerId ?? '')).toBe(false);
    // 跨目标：同一会话里换了目标线路，未满 10 分钟不再自动展开。
    const otherTarget: CrosslinePageContext = { ...context, origin: 'https://javdb580.com', targetHost: 'javdb580.com' };
    const early = await service.status(otherTarget);
    expect(await service.claim(otherTarget, early.offerId ?? '')).toBe(false);
    // 满 10 分钟才放行跨目标的那一次自动展开。
    harness.now += CROSSLINE_GLOBAL_INTERVAL_MS;
    const later = await service.status(otherTarget);
    expect(await service.claim(otherTarget, later.offerId ?? '')).toBe(true);
    // 与跨目标间隔解耦：间隔已经放行，同一目标在本会话里也不会再自动展开第二次。
    harness.now += CROSSLINE_GLOBAL_INTERVAL_MS;
    const pastIntervalSameTarget = await service.status({ ...context, documentId: 'third-document' });
    expect(await service.claim({ ...context, documentId: 'third-document' }, pastIntervalSameTarget.offerId ?? '')).toBe(false);
    // 会话记账落在 session 区：后台重启重建服务后，同一目标仍不自动展开。
    const restarted = createCrosslinePromptService(deps);
    const reopened = await restarted.status(context);
    expect(await restarted.claim(context, reopened.offerId ?? '')).toBe(false);
  });

  it('关闭提示只写 dismiss 原因，与可信退出各自独立', async () => {
    const jar: Jar = [sessionCookie('javdb.com', 'source-session')];
    stubStorage(jar);
    const reply = await handleCrosslinePromptMessage({ type: 'JAVDB_CROSSLINE_PAGE:STATUS' }, sender);
    await handleCrosslinePromptMessage({ type: 'JAVDB_CROSSLINE_PAGE:DISMISS', offerId: reply.status?.offerId ?? '' }, sender);
    expect(await suppressionItems()).toEqual({ '0:javdb575.com': { reason: 'dismiss', until: harness.now + 86_400_000 } });
    // 关闭只压提示，不该顺手把退出才有的自动桥停手也带上。
    const { writes } = stubStorage(jar);
    await bridgeJavdbSessionCookie(jar[0]);
    expect(writes['javdb575.com']).toBe(1);
  });
});
