/**
 * @file imageSearchOcr.spec.ts
 * @description 「任务与备份 · 识图」站内识别真浏览器冒烟：本地 OCR 读图 → 提番号 → 查本地番号库。
 * 这张图是现场用 canvas 画的「SSIS-001」，文件名故意不带番号，确保标的是 OCR 而不是文件名。
 */
import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import {
  launchExtensionContext,
  suppressReleaseAnnouncementForTest,
  readExtensionId,
  extensionPageUrl,
} from '../../scripts/extensionHarness';
import { options } from './helpers/sourceSubscriptionFixture';

/** 1×1 白点：读不出任何文字，用于验证「OCR 空 → 文件名兜底」 */
const BLANK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** 现场画一张白底黑字的番号图，返回 PNG buffer（不依赖任何外部图片资源） */
async function drawCodeImage(page: import('@playwright/test').Page, text: string): Promise<Buffer> {
  const dataUrl = await page.evaluate(code => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 320;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d 上下文不可用');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 140px "DejaVu Sans", Arial, Helvetica, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(code, 70, 170);
    return canvas.toDataURL('image/png');
  }, text);
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

test('识图页：站内识别靠本地 OCR 读出图上的番号（文件名不含番号）', async ({}, info) => {
  const profile = info.outputPath('profile-image-search-ocr');
  const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    // 只盯 OCR 相关的外部地址：扩展自己的 bootstrap/更新检查本来就会出网，和这件事无关
    const ocrRequests: string[] = [];
    // OCR 资源是不是懒加载：打开页面时一个都不该拉，点「开始识图」后才拉
    const ocrAssetRequests: string[] = [];
    context.on('request', request_ => {
      const url = request_.url();
      if (/tesseract|tessdata|jsdelivr|unpkg|cdn\./i.test(url)) ocrRequests.push(url);
      if (/assets\/ocr\//.test(url)) ocrAssetRequests.push(url);
    });
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);

    const page = await context.newPage();
    // OCR 的 worker 什么时候起来：打开页面不该有，点了「开始识图」才有
    const workerUrls: string[] = [];
    page.on('worker', worker => workerUrls.push(worker.url()));
    const consoleErrors: string[] = [];
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    await page.goto(
      extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-image-search',
    );
    await expect(page.locator('#image-search-root')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.image-search-source-note')).toContainText('图上的文字');
    // 打开识图页还没点开始：OCR 的 worker/core/语言包不该发起加载
    expect(ocrAssetRequests).toEqual([]);
    expect(workerUrls).toEqual([]);

    // 图上的番号：文件名是 shot.png，里面没有任何番号，命中只可能来自 OCR
    const codePng = await drawCodeImage(page, 'SSIS-001');
    await page.setInputFiles('#image-search-file', {
      name: 'shot.png',
      mimeType: 'image/png',
      buffer: codePng,
    });
    await expect(page.locator('#image-search-name')).toHaveText('shot.png');

    // 点开始后要能观察到「识别中…」状态（用 MutationObserver 记录，避免和 OCR 速度赛跑）
    await page.evaluate(() => {
      const button = document.getElementById('image-search-start');
      const scope = window as unknown as { __ocrBusySeen?: boolean };
      scope.__ocrBusySeen = false;
      if (!button) return;
      const observer = new MutationObserver(() => {
        if ((button.textContent || '').includes('识别中')) scope.__ocrBusySeen = true;
      });
      observer.observe(button, { childList: true, characterData: true, subtree: true });
    });

    await page.getByRole('button', { name: '开始识图' }).click();

    // OCR 冷启动要加载 worker + wasm + 语言包，给足时间但不放宽断言
    await expect(page.locator('.image-search-match strong')).toHaveText('SSIS-001', { timeout: 60_000 });
    await expect(page.locator('.image-search-match .image-search-pill')).toHaveText('未收录');
    await expect(page.locator('.image-search-match a', { hasText: '在原站搜索' })).toHaveAttribute(
      'href',
      'https://javdb.com/search?q=SSIS-001&f=all',
    );
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { __ocrBusySeen?: boolean }).__ocrBusySeen)).toBe(true);
    await page.screenshot({ path: info.outputPath('image-search-ocr-hit.png'), fullPage: true });

    // 纯白图 + 文件名带番号 → OCR 读不出字，才回退用文件名的番号
    await page.setInputFiles('#image-search-file', {
      name: 'MIDE-012.png',
      mimeType: 'image/png',
      buffer: BLANK_PNG,
    });
    await page.getByRole('button', { name: '开始识图' }).click();
    await expect(page.locator('.image-search-match strong')).toHaveText('MIDE-012', { timeout: 60_000 });
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(2);

    // 纯白图 + 文件名也没番号 → 明确「没读出番号」，不伪造
    await page.setInputFiles('#image-search-file', {
      name: 'clipboard.png',
      mimeType: 'image/png',
      buffer: BLANK_PNG,
    });
    await page.getByRole('button', { name: '开始识图' }).click();
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(3);
    await expect(page.locator('#image-search-rows .image-search-pill.is-empty')).toHaveCount(1);
    await expect(page.locator('#image-search-result-body')).toContainText('没读出番号');
    await page.screenshot({ path: info.outputPath('image-search-ocr-mixed.png'), fullPage: true });

    // OCR 资源全部来自扩展包内：没有任何 tesseract / 语言包 / CDN 请求发出去
    expect(ocrRequests).toEqual([]);
    // 点了站内识别之后才真的把本机 OCR 的 worker 拉起来（懒加载）
    expect(workerUrls.some(url => url.includes('assets/ocr/worker.min.js'))).toBe(true);
    // OCR 真跑通了就不该有 wasm/CSP 相关报错
    expect(consoleErrors.filter(text => /wasm|CSP|Content Security Policy/i.test(text))).toEqual([]);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});