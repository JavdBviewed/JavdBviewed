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

/**
 * 合成卡片贴近真站公开几何（2026-12-27 抓取 main.css 核对）：
 * 等宽 200px（.movie-box margin:10px + width:180px 等效桌面 167px 比例）、封面高 150px、
 * .photo-info 高度随标题行数不等 → 瀑布流砖块不等高；所有卡片都是绝对定位砖块（无固定卡片高度）。
 */
const CARD_CSS = `
#waterfall{position:relative;margin:10px auto;width:420px}
#waterfall .item{width:200px;background:#f9f9f9}
#waterfall .movie-box{display:block;background:#fff;overflow:hidden;margin:10px;width:180px;padding:0;border:none;border-radius:0;box-shadow:0 1px 3px rgba(0,0,0,.3);color:inherit;text-decoration:none}
#waterfall .photo-frame{overflow:hidden;height:150px;margin:0;background:#ddd}
#waterfall .photo-frame img{height:150px;width:100%;object-fit:cover;display:block}
#waterfall .photo-info{word-wrap:break-word;display:block;padding:10px;line-height:23px;color:#333;background:#FAFAFA;border-top:1px solid #F2F2F2;font-size:13px}
#waterfall .item-tag{white-space:nowrap}
#waterfall date{color:#CC0000;font-size:12px}
`;
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const card = (id: string, title: string, extraLines = 0) =>
  `<div class="item" data-id="${id}"><a class="movie-box" href="/${id}"><div class="photo-frame"><img src="${PIXEL}" title="${title}" alt=""></div>`
  + `<div class="photo-info"><span>${title}${extraLines > 0 ? '<br>' + '不等高卡片标题换行占位文字'.repeat(extraLines) : ''}`
  + `<div class="item-tag"><button type="button" disabled title="包含高清HD的磁力連結">高清</button></div>`
  + `<date>${id}</date> / <date>2026-01-01</date></span></div></a></div>`;

/** 站点原生 masonry 的最小同形替身：按砖块真实高度分两列摆放，reload()/reloadItems()+layout() 都重新量高。 */
const layoutScript = `<script>
(function(){
  var root = document.querySelector('#waterfall');
  var m = {
    options: { itemSelector: '.item' },
    items: [],
    reloadItems: function(){ this.items = Array.prototype.slice.call(root.querySelectorAll(this.options.itemSelector)); },
    layout: function(){
      var cols = [0, 0];
      for (var i = 0; i < this.items.length; i++) {
        var el = this.items[i];
        var col = cols[0] <= cols[1] ? 0 : 1;
        var h = Math.ceil(el.getBoundingClientRect().height);
        el.style.position = 'absolute';
        el.style.left = (col * 210) + 'px';
        el.style.top = cols[col] + 'px';
        cols[col] += h;
      }
      root.style.height = Math.max(cols[0], cols[1]) + 'px';
      var prev = window.__javbusMasonry || { layouts: 0 };
      window.__javbusMasonry = { selector: this.options.itemSelector, layouts: prev.layouts + 1, bricks: this.items.length };
    },
    reload: function(){ this.reloadItems(); this.layout(); }
  };
  window.jQuery = function(){ return { data: function(){ return m; } }; };
  m.reload();
})();
</script>`;

const listCards = [
  card('ABC-001', 'ABC-001 已看样本', 0),
  card('DEF-002', 'DEF-002 想看样本', 2),
  card('GHI-003', 'GHI-003 收藏样本', 0),
  card('JKL-004', 'JKL-004 清单样本', 1),
  card('MNO-005', 'MNO-005 普通样本一', 3),
  card('PQR-006', 'PQR-006 普通样本二', 0),
].join('');
const listBody = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${CARD_CSS}</style></head><body style="background:#fff;color:#000"><h1>JavBus 合成列表</h1><div id="waterfall">${listCards}</div><a id="next" href="/page/2">Next</a>${layoutScript}</body></html>`;

/** 第二个夹具：带一张命中关键词规则的卡片（标题含 BLOCKED），验证关键词隐藏后 masonry 排除隐藏砖块并重排。 */
const filteredListBody = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${CARD_CSS}</style></head><body style="background:#fff;color:#000"><h1>JavBus 合成列表（关键词过滤）</h1><div id="waterfall">${listCards}${card('BLK-007', 'BLOCKED 关键词命中样本', 1)}</div><a id="next" href="/page/2">Next</a>${layoutScript}</body></html>`;

const detailBody = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#fff;color:#000"><div class="container"><h3>ABC-001 Synthetic movie</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> <span>ABC-001</span></p><span class="header">_tag:</span> <a href="/label/a">tagA</a> <a href="/label/b">tagB</a></div></div></div></body></html>`;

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
    const cards = [...document.querySelectorAll('.item')].map(c => ({ id: (c as HTMLElement).dataset.id ?? '', r: c.getBoundingClientRect(), el: c }));
    const overlap = (a: DOMRect, b: DOMRect, pad = 0.5) => a.left < b.right - pad && a.right > b.left + pad && a.top < b.bottom - pad && a.bottom > b.top + pad;
    for (const el of hosts) {
      const r = el.getBoundingClientRect();
      const ownBrick = el.closest('.item');
      const ownId = ownBrick instanceof HTMLElement ? ownBrick.dataset.id ?? '' : '';
      const ownRect = ownBrick ? ownBrick.getBoundingClientRect() : null;
      const ownBlocked = ownBrick ? [...ownBrick.querySelectorAll('.photo-frame, .photo-info')].map(n => n.getBoundingClientRect()) : [];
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
        // 卡片内注入物（快捷按钮等）的几何：归属砖块、是否仍在砖块内、是否压住自己的封面/标题信息区。
        ownId: ownId || null,
        insideOwnBrick: ownRect && r.width > 0 && r.height > 0 ? (r.left >= ownRect.left - 1 && r.right <= ownRect.right + 1 && r.top >= ownRect.top - 1 && r.bottom <= ownRect.bottom + 1) : null,
        overlapsOwnCover: r.width > 0 && r.height > 0 && ownBlocked.some(block => overlap(r, block)),
        overlappingCards: cards.filter(c => c.id !== ownId && c.r.width > 0 && overlap(r, c.r)).map(c => c.id),
      });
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
    // JavBus 瀑布流卡片：快捷按钮必须走文档流留在自己的砖块里，不压封面/标题信息区，也不压到别的卡片。
    const visibleCardHosts = (measures.listLight as Array<Record<string, any>>).filter(h => h.ownId && h.rect.w > 0 && h.rect.h > 0);
    expect(visibleCardHosts.length).toBeGreaterThanOrEqual(5);
    for (const host of visibleCardHosts) {
      expect(host.position, `卡片快捷按钮宿主应走文档流：${JSON.stringify(host)}`).toBe('static');
      expect(host.overlapsOwnCover, `快捷按钮不应压住封面/标题信息区：${JSON.stringify(host)}`).toBe(false);
      expect(host.overlappingCards, `快捷按钮不应压到其它卡片：${JSON.stringify(host)}`).toEqual([]);
      expect(host.insideOwnBrick, `快捷按钮应留在自己的卡片内：${JSON.stringify(host)}`).toBe(true);
    }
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

test('javbus 列表：快捷按钮在等宽不等高瀑布流内走文档流不遮挡不溢出；关键词过滤隐藏后排除砖块并重排', async ({}, info) => {
  const profile = info.outputPath('profile-card-layout');
  const options = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' },
    process.cwd(),
  );
  const context = await launchExtensionContext(options, { headless: true });
  const shotsDir = path.join(info.project.outputDir, 'shots');
  try {
    await mkdir(shotsDir, { recursive: true });
    await context.route(/^https?:\/\//, (route) => {
      const url = route.request().url();
      if (url.startsWith(`${HOST}/`)) return route.fulfill({ contentType: 'text/html', body: filteredListBody });
      return route.abort();
    });
    await suppressReleaseAnnouncementForTest(context);
    const dash = await context.newPage();
    await dash.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-records`);
    await expect(dash.locator('.records-page')).toBeVisible({ timeout: 30_000 });
    await dash.evaluate(async () => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      const contentFilter = { ...(settings.contentFilter || {}), showFilteredCount: false, keywordRules: [{ id: 'e2e-blocked', name: '隐藏 BLOCKED', keyword: 'BLOCKED', isRegex: false, caseSensitive: false, action: 'hide', enabled: true, fields: ['title'] }] };
      const userExperience = { ...(settings.userExperience || {}), enableContentFilter: true };
      const listEnhancement = { ...(settings.listEnhancement || {}), enabled: true, showStatusBadge: true, enableStatusQuickAction: true };
      await chrome.storage.local.set({ settings: { ...settings, contentFilter, userExperience, listEnhancement } });
    });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${HOST}/`);
    await expect(page.locator('.item [data-site-movie-card][data-site-movie-card-layout="flow"]').first()).toBeAttached({ timeout: 30_000 });
    await expect(page.locator('.item[data-hidden-by-filter="true"]')).toHaveCount(1, { timeout: 30_000 });
    // 等防抖后的 SITE_LIST:REFLOW 在后台经 MAIN 世界调用原生 masonry 重新量高：首屏初始布局 1 次 + 至少一次重排。
    await expect.poll(async () => page.evaluate(() => (window as any).__javbusMasonry?.layouts ?? 0), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(400);
    const report = await page.evaluate(() => {
      const overlap = (a: DOMRect, b: DOMRect, pad = 0.5) => a.left < b.right - pad && a.right > b.left + pad && a.top < b.bottom - pad && a.bottom > b.top + pad;
      const bricks = [...document.querySelectorAll<HTMLElement>('.item')].map(el => ({ id: el.dataset.id ?? '', rect: el.getBoundingClientRect(), hidden: getComputedStyle(el).display === 'none', hostCount: el.querySelectorAll(':scope > [data-site-movie-card]').length }));
      const hosts = [...document.querySelectorAll<HTMLElement>('.item [data-site-movie-card]')].map(el => {
        const brick = el.closest('.item') as HTMLElement | null;
        const ownRect = brick?.getBoundingClientRect() ?? null;
        const r = el.getBoundingClientRect();
        const covered = brick ? [...brick.querySelectorAll('.photo-frame, .photo-info')].map(n => n.getBoundingClientRect()) : [];
        return {
          id: brick?.dataset.id ?? '', layout: el.getAttribute('data-site-movie-card-layout'), position: getComputedStyle(el).position,
          width: Math.round(r.width), height: Math.round(r.height), brickWidth: ownRect ? Math.round(ownRect.width) : 0,
          inside: ownRect ? (r.left >= ownRect.left - 1 && r.right <= ownRect.right + 1 && r.top >= ownRect.top - 1 && r.bottom <= ownRect.bottom + 1) : false,
          overlapsOwnCover: covered.some(block => overlap(r, block)),
          overlappingOtherBricks: bricks.filter(b => b.id !== (brick?.dataset.id ?? '') && !b.hidden && overlap(r, b.rect)).map(b => b.id),
          overflowRight: ownRect ? r.right > ownRect.right + 1 : false,
          overflowViewport: r.right > document.documentElement.clientWidth + 1,
        };
      });
      const masonry = (window as any).__javbusMasonry ?? null;
      const visibleBricks = bricks.filter(b => !b.hidden);
      return {
        bricks, hosts, masonry,
        hiddenIds: bricks.filter(b => b.hidden).map(b => b.id),
        distinctBrickHeights: [...new Set(visibleBricks.map(b => Math.round(b.rect.height)))].sort((a, b) => a - b),
      };
    });
    const visibleHosts = report.hosts.filter(h => h.width > 0 && h.height > 0);
    expect(visibleHosts).toHaveLength(6);
    for (const host of visibleHosts) {
      expect(host.layout, JSON.stringify(host)).toBe('flow');
      expect(host.position, JSON.stringify(host)).toBe('static');
      expect(host.inside, JSON.stringify(host)).toBe(true);
      expect(host.overlapsOwnCover, JSON.stringify(host)).toBe(false);
      expect(host.overlappingOtherBricks, JSON.stringify(host)).toEqual([]);
      expect(host.overflowRight, JSON.stringify(host)).toBe(false);
      expect(host.overflowViewport, JSON.stringify(host)).toBe(false);
      expect(host.width, JSON.stringify(host)).toBeLessThanOrEqual(host.brickWidth);
    }
    // 等宽不等高：可见砖块高度至少两种；每个砖块（含被关键词隐藏的）只挂一份快捷按钮。
    expect(report.distinctBrickHeights.length).toBeGreaterThanOrEqual(2);
    expect(report.bricks.every(b => b.hostCount === 1)).toBe(true);
    // 关键词隐藏生效，且原生 masonry 的砖块集合排除了被隐藏的卡、只剩 6 张可见卡。
    expect(report.hiddenIds).toEqual(['BLK-007']);
    expect(report.masonry?.bricks).toBe(6);
    expect(String(report.masonry?.selector)).toContain('data-hidden-by-filter');
    await page.screenshot({ path: path.join(shotsDir, 'javbus-card-layout.png'), fullPage: true });
    await writeFile(path.join(shotsDir, 'javbus-card-layout-result.json'), JSON.stringify({ syntheticPage: true, realMV3: true, report }, null, 2));
    console.log('JAVBUS_CARD_LAYOUT=' + JSON.stringify({ visibleHosts: visibleHosts.length, distinctBrickHeights: report.distinctBrickHeights, masonry: report.masonry, hiddenIds: report.hiddenIds }));
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
