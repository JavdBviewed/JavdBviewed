/**
 * @file javbusPanelVisualAudit.spec.ts
 * @description JavBus 注入面板视觉巡检：真实 MV3 扩展挂载合成列表/详情页，
 *   明暗双主题 + 桌面/移动视口逐态截图（2026-11-21 反馈#3「截图自检」），
 *   并采集每个注入宿主的几何/样式数值做程序化复核（重叠、越宽、字号、对比度）。
 *   截图输出 shots/ 供人工浏览；数值输出 result.json。
 * @module tests/extension-e2e
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile, mkdir } from 'node:fs/promises';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const HOST = 'https://www.javbus.com';
const ref = (id: string) => ({ siteId: 'javbus', kind: 'movie', externalId: id });

const card = (id: string, label: string) =>
  `<div class="item" data-id="${id}" style="width:200px;height:180px;background:#f9f9f9"><a class="movie-box" href="/${id}" style="display:block;height:150px;background:#ddd"><div class="photo-info"><date>${label}</date></div></a></div>`;

const layoutScript = `<script>const root=document.querySelector('#waterfall');const m={options:{itemSelector:'.item'},reloadItems(){this.items=[...root.querySelectorAll(this.options.itemSelector)]},layout(){this.items.forEach((e,i)=>{e.style.position='absolute';e.style.left=(i%2)*210+'px';e.style.top=Math.floor(i/2)*190+'px'});root.style.height=Math.ceil(this.items.length/2)*190+'px'}};window.jQuery=()=>({data:()=>m});m.reloadItems();m.layout();</script>`;

const listBody = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#fff;color:#000"><h1>JavBus 合成列表</h1><div id="waterfall" style="position:relative;width:420px">${card('ABC-001', 'ABC-001 已看样本')}${card('DEF-002', 'DEF-002 想看样本')}${card('GHI-003', 'GHI-003 收藏样本')}${card('JKL-004', 'JKL-004 清单样本')}${card('MNO-005', 'MNO-005 普通样本一')}${card('PQR-006', 'PQR-006 普通样本二')}</div><a id="next" href="/page/2">Next</a>${layoutScript}</body></html>`;

const detailBody = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#fff;color:#000"><div class="container"><h3>ABC-001 Synthetic movie</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> <span>ABC-001</span></p><span class="header">_tag:</span> <a href="/label/a">tagA</a> <a href="/label/b">tagB</a></div></div></div></body></html>`;

async function send(page: Page, body: Record<string, unknown>): Promise<any> {
  return page.evaluate((request) => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(request, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(response);
    });
  }), body);
}

/** 对页面全部注入宿主采集几何+样式数值，含 shadow 内首层元素的配色对比。 */
async function measureHosts(page: Page) {
  return page.evaluate(() => {
    const luminance = (rgb: string) => {
      const m = rgb.match(/(\d+(\.\d+)?)/g); if (!m) return null;
      const [r, g, b] = m.slice(0, 3).map(v => Number(v) / 255);
      const f = (c: number) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (fg: string, bg: string) => {
      const a = luminance(fg), b = luminance(bg); if (a == null || b == null) return null;
      const [hi, lo] = a > b ? [a, b] : [b, a]; return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };
    const out: any[] = [];
    const hosts = document.querySelectorAll('[data-site-movie-status],[data-site-movie-filter],[data-site-movie-card],[data-site-movie-lists],[data-site-movie-media],[data-site-movie-source],[data-collection-favorite-import],[data-javdb-extension-owned]');
    for (const el of hosts) {
      const r = el.getBoundingClientRect();
      const shadow = (el as HTMLElement).shadowRoot;
      const first = shadow?.querySelector('section,div,p') as Element | undefined;
      const cs = first ? getComputedStyle(first) : null;
      const hostCs = getComputedStyle(el);
      const pageBg = getComputedStyle(document.body).backgroundColor;
      out.push({
        kind: [...el.attributes].map(a => a.name).filter(n => n.startsWith('data-')).join(','),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        inViewport: r.width > 0 && r.height > 0,
        overflowX: r.right > document.documentElement.clientWidth + 1,
        panelBg: cs?.backgroundColor ?? null, panelColor: cs?.color ?? null,
        contrastVsPanel: cs ? contrast(cs.color, cs.backgroundColor) : null,
        contrastPanelVsPage: cs ? contrast(cs.backgroundColor, pageBg) : null,
        fontSize: cs?.fontSize ?? null, borderRadius: cs?.borderRadius ?? null,
        zIndex: hostCs.zIndex || 'auto', position: hostCs.position,
        forcedLight: (el.shadowRoot?.querySelector('style')?.textContent || '').includes(':host{color-scheme:light}'),
      });
    }
    const cards = [...document.querySelectorAll('.item')].map(c => ({ id: (c as HTMLElement).dataset.id ?? '', r: c.getBoundingClientRect() }));
    for (const entry of out) {
      entry.overlappingCards = cards.filter(c => c.r.left < entry.rect.x + entry.rect.w && c.r.right > entry.rect.x && c.r.top < entry.rect.y + entry.rect.h && c.r.bottom > entry.rect.y).map(c => c.id);
    }
    return out;
  });
}

test.setTimeout(240_000);
test.use({ actionTimeout: 8_000, navigationTimeout: 25_000 });
test('captures and measures javbus injected panels under light/dark and desktop/mobile', async ({}, info) => {
  const profile = info.outputPath('profile');
  const options = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' },
    process.cwd(),
  );
  const context = await launchExtensionContext(options, { headless: true });
  const shotsDir = path.join(info.project.outputDir, 'shots');
  const shots: string[] = []; const measures: Record<string, unknown> = {};
  try {
    await mkdir(shotsDir, { recursive: true });
    await context.route(/^https?:\/\//, (route) => {
      const url = route.request().url();
      if (url.startsWith(`${HOST}/ABC-001`)) return route.fulfill({ contentType: 'text/html', body: detailBody });
      if (url.startsWith(`${HOST}/`)) return route.fulfill({ contentType: 'text/html', body: listBody });
      return route.abort();
    });
    await suppressReleaseAnnouncementForTest(context);

    const dash = await context.newPage();
    await dash.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-records`);
    await expect(dash.locator('.records-page')).toBeVisible({ timeout: 30_000 });
    await dash.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, display: { ...settings.display, hideViewed: true }, listEnhancement: { ...settings.listEnhancement, enabled: true }, userExperience: { ...settings.userExperience, enableSourceInfoPanel: true } } }); }); // 2026-11-22 面板默认关；巡检含来源面板宿主，显式开
    expect((await send(dash, { type: 'SITE_MOVIE:SET_STATUS', ref: ref('ABC-001'), status: 'viewed', expectedBindingRevision: 0 })).success).toBe(true);
    expect((await send(dash, { type: 'SITE_MOVIE:SET_STATUS', ref: ref('DEF-002'), status: 'want', expectedBindingRevision: 0 })).success).toBe(true);
    expect((await send(dash, { type: 'SITE_MOVIE:SET_FAVORITE', ref: ref('GHI-003'), isFavorite: true, expectedBindingRevision: 0 })).success).toBe(true);
    const list = { id: 'visual-list', name: '巡检清单', source: 'local', type: 'local', createdAt: 1, updatedAt: 1 };
    expect((await send(dash, { type: 'DB:LISTS_PUT', payload: { record: list } })).success).toBe(true);
    expect((await send(dash, { type: 'SITE_MOVIE:SET_STATUS', ref: ref('JKL-004'), status: 'browsed', expectedBindingRevision: 0 })).success).toBe(true);

    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto(`${HOST}/`);
    await expect(page.locator('[data-site-movie-filter]')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const filter = page.locator('[data-site-movie-filter]');
    measures.filterMounted = (await filter.count()) > 0;
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(shotsDir, 'list-light.png'), fullPage: true }); shots.push('list-light.png');
    measures.listLight = await measureHosts(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(shotsDir, 'list-dark.png'), fullPage: true }); shots.push('list-dark.png');
    measures.listDark = await measureHosts(page);
    if (measures.filterMounted) {
      const btn = filter.getByRole('button');
      if (await btn.count()) { await btn.first().click().catch(() => void 0); await page.waitForTimeout(500); }
      await page.screenshot({ path: path.join(shotsDir, 'list-filter-interacted-dark.png'), fullPage: true }); shots.push('list-filter-interacted-dark.png');
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(shotsDir, 'list-mobile-dark.png'), fullPage: true }); shots.push('list-mobile-dark.png');
    measures.listMobileDark = await measureHosts(page);
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto(`${HOST}/ABC-001`);
    const statusMounted = await page.locator('[data-site-movie-status]').waitFor({ state: 'attached', timeout: 30_000 }).then(() => true).catch(() => false);
    measures.detailStatusMounted = statusMounted;
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(shotsDir, 'detail-light.png'), fullPage: true }); shots.push('detail-light.png');
    measures.detailLight = await measureHosts(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(shotsDir, 'detail-dark.png'), fullPage: true }); shots.push('detail-dark.png');
    measures.detailDark = await measureHosts(page);
    if (statusMounted) {
      const panel = page.locator('[data-site-movie-status]');
      const detailsToggle = panel.locator('details summary');
      if (await detailsToggle.count()) {
        await detailsToggle.first().click().catch(() => void 0); await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(shotsDir, 'detail-related-expanded-dark.png'), fullPage: true }); shots.push('detail-related-expanded-dark.png');
      }
      const listButton = panel.getByRole('button', { name: '本地清单', exact: true });
      if (await listButton.count()) {
        await listButton.click().catch(() => void 0); await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(shotsDir, 'detail-listpicker-open-dark.png'), fullPage: true }); shots.push('detail-listpicker-open-dark.png');
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(shotsDir, 'detail-mobile-dark.png'), fullPage: true }); shots.push('detail-mobile-dark.png');
      measures.detailMobileDark = await measureHosts(page);
    }

    await writeFile(path.join(shotsDir, 'result.json'), JSON.stringify({ syntheticPage: true, realMV3: true, shots, measures }, null, 2));
    expect(shots.length).toBeGreaterThanOrEqual(6);
    console.log('AUDIT_RESULT=' + JSON.stringify({ shots, filterMounted: measures.filterMounted, statusMounted: measures.detailStatusMounted }));
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
