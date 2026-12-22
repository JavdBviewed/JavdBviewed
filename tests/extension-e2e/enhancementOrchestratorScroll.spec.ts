/**
 * @file enhancementOrchestratorScroll.spec.ts
 * @description 调度中心页面化视图的页面滚动回归：内嵌骨架搬进设置页正文后，
 * 页面内容超出视口时必须能正常纵向滚动（不能再被全局弹窗滚动锁钉住）。
 * @module tests/extension-e2e
 */
import { expect, test } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

test.describe('settings React pages in Chromium · 增强设置调度中心页面滚动', () => {
  test('keeps the page vertically scrollable on the orchestrator hash route', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('orchestrator-scroll-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      contextOptions: { viewport: { width: 1280, height: 720 } },
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(
        extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings/orchestrator'),
        { waitUntil: 'domcontentloaded' },
      );

      await expect(page.locator('#enhancementOrchestratorView')).toBeVisible();
      await expect(page.locator('#orchestratorModal')).toHaveClass(/enh-orch-inline/);
      await expect(page.locator('#orchestratorModalContent')).toBeAttached();
      // 等骨架初始化与指标/编排刷新落定，确保页面高度已展开到真实内容高度。
      await expect.poll(async () => page.evaluate(() => {
        const host = document.getElementById('orchestratorViewHost');
        return host ? host.getBoundingClientRect().height : 0;
      })).toBeGreaterThan(100);

      const layout = await page.evaluate(() => {
        const doc = document.documentElement;
        return {
          scrollHeight: doc.scrollHeight,
          clientHeight: doc.clientHeight,
          scrollTop: doc.scrollTop,
          bodyLocked: document.body.classList.contains('modal-open'),
          htmlOverflowY: getComputedStyle(doc).overflowY,
          inlineMarked: document.getElementById('orchestratorModal')?.hasAttribute('data-modal-inline-embed') ?? false,
        };
      });
      expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight);
      expect(layout.scrollTop).toBe(0);
      // 内嵌视图是正文一部分，不是覆盖视口的弹窗：不得触发背景滚动锁。
      expect(layout.bodyLocked).toBe(false);
      expect(layout.htmlOverflowY).not.toBe('hidden');
      expect(layout.inlineMarked).toBe(true);

      // 真实滚轮：滚轮落在页面内容上应带动文档纵向滚动。
      await page.mouse.move(640, 500);
      await page.mouse.wheel(0, 700);
      await expect.poll(async () => page.evaluate(() => window.scrollY), { timeout: 5_000 }).toBeGreaterThan(0);
      const wheelScrollY = await page.evaluate(() => window.scrollY);
      expect(wheelScrollY).toBeGreaterThan(0);

      // 脚本滚动也应生效，且能滚到接近底部。
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect.poll(async () => page.evaluate(() => {
        const doc = document.documentElement;
        return doc.scrollTop + doc.clientHeight >= doc.scrollHeight - 2;
      }), { timeout: 5_000 }).toBe(true);

      await page.evaluate(() => window.scrollTo(0, 0));
      await expect.poll(async () => page.evaluate(() => window.scrollY)).toBe(0);

      const screenshotPath = testInfo.outputPath('orchestrator-scroll.png');
      await page.screenshot({ path: screenshotPath, fullPage: false });
      await testInfo.attach('orchestrator-scroll', { path: screenshotPath, contentType: 'image/png' });

      // 窄屏/较小视口下仍保留文档滚动，不被固定高度裁切。
      await page.setViewportSize({ width: 820, height: 600 });
      await expect.poll(async () => page.evaluate(() => {
        const doc = document.documentElement;
        return doc.scrollHeight > doc.clientHeight;
      })).toBe(true);
      await page.mouse.move(400, 300);
      await page.mouse.wheel(0, 500);
      await expect.poll(async () => page.evaluate(() => window.scrollY), { timeout: 5_000 }).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });
});
