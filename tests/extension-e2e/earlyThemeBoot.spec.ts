/**
 * @file earlyThemeBoot.spec.ts
 * @description 真浏览器验收：早期主题预涂是否真的在「站点脚本之前」把主题打上根元素
 * @module tests/extension-e2e
 *
 * 判据用的是页面自己的记号：fixture 页 `<head>` 里的内联脚本在解析到那一刻读一次
 * `documentElement[data-theme]`。内容脚本必须早于这段内联脚本才有意义——
 * 只断言「加载完属性是 dark」证明不了任何事（站点自己也会设）。
 *
 * 这条用例同时是「为什么预涂脚本不能写在 src 里」的证据：把它做成 src 的 TS 入口时，
 * @crxjs 套的那层 `await import(chrome.runtime.getURL(...))` 让内联脚本先跑，本用例拿到 null（12-11 实测）。
 */
import { createServer, type Server } from 'node:http';
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { launchExtensionContext, readExtensionId, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';

const MIRROR_KEY = 'javdb-ext-site-theme-mirror';
const STYLE_ID = 'javdb-ext-early-theme-style';

/**
 * fixture 页：
 * 1. head 内联脚本读根属性 → `window.__themeAtHeadScript`（这就是「首帧」判据）；
 * 2. body 尾部脚本模拟站点自己的主题引擎（晚到，且**只在没有属性时**才设，
 *    与真实站点一致——否则它会把内容脚本的结果盖掉，测出来的是站点赢而不是扩展早）。
 */
const fixtureHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>early theme fixture</title>
<style>body{margin:0;font-family:sans-serif}</style>
<script>window.__themeAtHeadScript = document.documentElement.getAttribute('data-theme');</script>
</head>
<body>
<main>fixture</main>
<script>
  window.__siteThemeRuns = (window.__siteThemeRuns || 0) + 1;
  if (!document.documentElement.hasAttribute('data-theme')) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
</script>
</body>
</html>`;

async function startFixtureServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(fixtureHtml);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture server 未返回端口');
  return { server, port: address.port };
}

test.describe('早期主题预涂', () => {
  test('首次访问不动页面，第二次访问在站点脚本之前就上装主题', async ({}, testInfo) => {
    const { server, port } = await startFixtureServer();
    const options = resolveExtensionHarnessOptions(
      { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile') },
      process.cwd(),
    );
    mkdirSync(testInfo.outputPath('profile'), { recursive: true });

    let context: Awaited<ReturnType<typeof launchExtensionContext>> | undefined;
    try {
      context = await launchExtensionContext(options, {
        headless: true,
        channel: 'chromium',
        extraArgs: [
          '--no-proxy-server',
          `--host-resolver-rules=MAP javdb.com 127.0.0.1:${port}, MAP * ~NOTFOUND`,
        ],
      });
      await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);

      const page = await context.newPage();
      const url = 'http://javdb.com/early-theme-fixture';

      // 第一次：本地还没有镜像 → 预涂不开工，站点自己设成 dark
      await page.goto(url, { waitUntil: 'load' });
      expect(await page.evaluate(() => (window as unknown as { __themeAtHeadScript: string | null }).__themeAtHeadScript)).toBeNull();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme')))
        .toBe('dark');
      // 站点跑完后镜像落盘（下一次刷新才有首帧主题）
      await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), MIRROR_KEY)).toBe('dark');

      // 第二次：有镜像 → 内容脚本必须赶在 head 内联脚本之前
      await page.reload({ waitUntil: 'load' });
      expect(
        await page.evaluate(() => (window as unknown as { __themeAtHeadScript: string | null }).__themeAtHeadScript),
        '早期主题没有在站点脚本之前上装：document_start 这层没生效',
      ).toBe('dark');
      // 预涂样式在位，且只声明 color-scheme
      const earlyStyle = await page.evaluate((id) => {
        const style = document.getElementById(id);
        return style ? style.textContent : null;
      }, STYLE_ID);
      expect(earlyStyle).toContain('color-scheme:dark');
      expect(earlyStyle).not.toContain('background');
    } finally {
      await context?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});