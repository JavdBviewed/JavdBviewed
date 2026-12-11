/**
 * @file scoutDomainAdapt.spec.ts
 * @description 零发版域名适配（scout）真浏览器用例：
 *   T1 javdb 镜像发现：清单里没有 javdb588.com，scout 在全站 document_start 认出规则 A，
 *      请求后台给当前标签注入主链并持久注册；页面出现主链注入标记，后台注册表与存储都落下该域。
 *      「线路监听器会不会也注入」这个混淆因子被消掉：线路 tab 监听器只在启动时按当时的线路装，
 *      本用例是启动后才把线路写进 storage 的，所以这次注入只可能来自 scout。
 *   T2 横幅发现：javbus.hair 顶部横幅里出现 newbus.casa，scout 按规则收下并交给后台
 *      registerContentScripts 持久注册（零发版就能认新防屏蔽地址）。
 * @module tests/extension-e2e
 */
import { expect, test, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import {
  launchExtensionContext,
  resolveExtensionHarnessOptions,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const JAVDB_MIRROR = 'javdb588.com';
const BUS_BANNER_HOST = 'javbus.hair';
const BUS_BANNER_TARGET = 'newbus.casa';

/** 一行影片卡片的列表页：主链的列表解析认得出内容，注入标记才会落下来。 */
const JAVDB_LIST_HTML = `<!doctype html><html><head><title>JavDB mirror</title></head><body>
<div class="movie-list">
  <div class="item"><a href="/v/abcd123"><div class="video-title"><strong>ABC-123</strong></div></a></div>
</div>
</body></html>`;

/** BUS 系站点顶部横幅：站点自己发布的防屏蔽地址名单。 */
const BUS_BANNER_HTML = `<!doctype html><html><head><title>JavBus mirror</title></head><body>
<nav class="notice-blue"><a href="https://${BUS_BANNER_TARGET}/">永久域名</a></nav>
<div class="container">JavBus</div>
</body></html>`;

function options(userDataDir: string) {
  return resolveExtensionHarnessOptions(
    {
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: path.resolve(userDataDir),
    },
    process.cwd(),
  );
}

/** 只放行被测域名，其余请求一律掐断（用例不碰真站）。 */
async function routeOnly(context: BrowserContext, origin: string, html: string): Promise<void> {
  await context.route(/^https?:\/\//, (route) => (
    new URL(route.request().url()).origin === origin
      ? route.fulfill({ contentType: 'text/html', body: html })
      : route.abort()
  ));
}

async function serviceWorker(context: BrowserContext) {
  return context.serviceWorkers().find((worker) => worker.url().startsWith('chrome-extension://'))
    ?? await context.waitForEvent('serviceworker');
}

test('scout 认出清单外的 javdb 镜像：注入主链并持久注册', async ({}, testInfo) => {
  const context = await launchExtensionContext(options(testInfo.outputPath('profile')), { headless: true });
  try {
    await suppressReleaseAnnouncementForTest(context);
    const worker = await serviceWorker(context);

    // 把镜像登记成一条用户线路（等于用户手里已有这条线）：站点身份按精确 origin 判定，
    // 缺这一条即使主链注进去也认不出站点。启动早已过，线路 tab 监听器不会为它重装。
    await worker.evaluate(async (origin) => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      const routes = { ...(settings.routes ?? {}) };
      const javdb = { ...(routes.javdb ?? {}) };
      const alternatives = Array.isArray(javdb.alternatives) ? javdb.alternatives : [];
      javdb.alternatives = [...alternatives, { url: origin, enabled: true }];
      routes.javdb = javdb;
      await chrome.storage.local.set({ settings: { ...settings, routes } });
    }, `http://${JAVDB_MIRROR}`);

    await routeOnly(context, `http://${JAVDB_MIRROR}`, JAVDB_LIST_HTML);
    const page = await context.newPage();
    await page.goto(`http://${JAVDB_MIRROR}/`);

    // 主链真的在这个域名上跑起来了（只有 scout 请求后台注入这条路能到这里）
    await expect(page.locator('html')).toHaveAttribute('data-javdb-extension-injected', '1', { timeout: 30_000 });

    await expect.poll(async () => worker.evaluate(async () => (
      (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id)
    )), { timeout: 20_000 }).toContain(`scout-domain-${JAVDB_MIRROR}`);

    const stored = await worker.evaluate(async () => {
      const { scout_registered_domains: state } = await chrome.storage.local.get('scout_registered_domains');
      return state as { domains?: string[]; updatedAt?: number } | undefined;
    });
    expect(stored?.domains).toContain(JAVDB_MIRROR);
    expect(stored?.updatedAt).toEqual(expect.any(Number));

    const script = await worker.evaluate(async (id) => {
      const scripts = await chrome.scripting.getRegisteredContentScripts();
      return scripts.find((entry) => entry.id === id) ?? null;
    }, `scout-domain-${JAVDB_MIRROR}`);
    // Chrome 会把 matches 重新排序，比集合不比顺序
    expect(script && [...(script.matches ?? [])].sort()).toEqual([
      `*://*.${JAVDB_MIRROR}/*`,
      `*://${JAVDB_MIRROR}/*`,
    ].sort());
    expect(script).toMatchObject({ persistAcrossSessions: true, runAt: 'document_end' });
  } finally {
    await context.close();
  }
});

test('scout 从 BUS 站横幅发现新防屏蔽地址并注册', async ({}, testInfo) => {
  const context = await launchExtensionContext(options(testInfo.outputPath('profile')), { headless: true });
  try {
    await suppressReleaseAnnouncementForTest(context);
    const worker = await serviceWorker(context);

    await routeOnly(context, `https://${BUS_BANNER_HOST}`, BUS_BANNER_HTML);
    const page = await context.newPage();
    await page.goto(`https://${BUS_BANNER_HOST}/`);

    // 横幅扫描是 4 次 × 800ms 的有界轮询，首次命中即发；给足一个扫描窗口再加余量。
    await expect.poll(async () => worker.evaluate(async () => (
      (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id)
    )), { timeout: 30_000 }).toEqual([`scout-domain-${BUS_BANNER_TARGET}`]);

    const stored = await worker.evaluate(async () => {
      const { scout_registered_domains: state } = await chrome.storage.local.get('scout_registered_domains');
      return state as { domains?: string[] } | undefined;
    });
    expect(stored?.domains).toEqual([BUS_BANNER_TARGET]);
  } finally {
    await context.close();
  }
});