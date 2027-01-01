/**
 * @file javbusListFeatures.test.ts
 * @description JavBus 列表功能接线 DOM 行为：入库胶囊（信息区追加）、热度特效（新种标记）、
 *              演员水印（封面左下）、排序增强（顶部行 + 三模式 + 会话记忆）。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STATE } from '../../apps/extension/src/features/contentState';
import { createJavbusListFeatures } from '../../apps/extension/src/features/listEnhancement/content/javbusListFeatures';
import type { ExtensionSettings } from '../../apps/extension/src/types';
import type { SitePage } from '../../apps/extension/src/features/siteSupport';
import type { InstallerContext } from '../../apps/extension/src/apps/content/installers/types';

vi.mock('../../apps/extension/src/features/actors', () => ({
  actorManager: {
    getAllActorsIndex: async () => [
      { id: 'a1', name: '鳥羽いく', aliases: [] },
      { id: 'a2', name: '黒川すみれ', aliases: [], blacklisted: true },
    ],
  },
}));

vi.mock('../../apps/extension/src/features/newWorks', () => ({
  newWorksManager: {
    getSubscriptions: async () => [{ actorId: 'a1' }],
  },
}));

const embyServer = { id: 'emby-main', type: 'emby', name: 'Main Emby', url: 'http://emby.local:8096', apiKey: 'secret', enabled: true };
const jellyfinServer = { id: 'jf-main', type: 'jellyfin', name: 'Main Jellyfin', url: 'http://jellyfin.local:8096', apiKey: 'secret', enabled: true };

function embyEntry(code: string): Record<string, unknown> {
  return { serverType: 'emby', serverName: 'Main Emby', serverUrl: 'http://emby.local:8096', itemId: `emby-${code}`, serverId: 'emby-server', itemName: `${code}.mkv`, updatedAt: 100 };
}

/** 真站形态卡片：.item > a.movie-box > (.photo-frame > img[title], .photo-info > span > (标题, .item-tag, date/date))。 */
function buildCard(code: string, title: string, tagText?: string): HTMLElement {
  const item = document.createElement('div');
  item.className = 'item';
  item.dataset.id = code;
  const box = document.createElement('a');
  box.className = 'movie-box';
  box.href = '/' + code;
  const frame = document.createElement('div');
  frame.className = 'photo-frame';
  const img = document.createElement('img');
  img.setAttribute('title', title);
  frame.appendChild(img);
  const info = document.createElement('div');
  info.className = 'photo-info';
  const span = document.createElement('span');
  span.appendChild(document.createTextNode(title));
  span.appendChild(document.createElement('br'));
  const tag = document.createElement('div');
  tag.className = 'item-tag';
  if (tagText) {
    const btn = document.createElement('button');
    btn.textContent = tagText;
    tag.appendChild(btn);
  }
  span.appendChild(tag);
  const d1 = document.createElement('date');
  d1.textContent = code;
  const d2 = document.createElement('date');
  d2.textContent = '2026-01-01';
  span.appendChild(d1);
  span.appendChild(document.createTextNode(' / '));
  span.appendChild(d2);
  info.appendChild(span);
  box.appendChild(frame);
  box.appendChild(info);
  item.appendChild(box);
  return item;
}

function makeList(codes: Array<{ code: string; title: string; tag?: string }>): HTMLElement {
  const waterfall = document.createElement('div');
  waterfall.id = 'waterfall';
  for (const { code, title, tag } of codes) waterfall.appendChild(buildCard(code, title, tag));
  document.body.appendChild(waterfall);
  return waterfall;
}

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

function makeSettings(overrides: Record<string, unknown> = {}): ExtensionSettings {
  return {
    emby: { mediaServers: [embyServer, jellyfinServer], libraryStatus: { enabled: true, showOnList: true, showOnDetail: true } },
    listEnhancement: {
      enabled: true,
      popularityEffects: { enabled: true, minRating: 4, minRatingCount: 350 },
      enableActorWatermark: true,
      actorWatermarkPosition: 'bottom-left',
      actorWatermarkOpacity: 0.8,
      sorting: { enabled: true, appendStrategy: 'auto-resort', autoResortPosition: 'preserve' },
      ...overrides,
    },
  } as unknown as ExtensionSettings;
}

function makeCtx(scheduleSpy = vi.fn()): { ctx: InstallerContext; schedule: ReturnType<typeof vi.fn> } {
  const schedule = scheduleSpy;
  const ctx = {
    siteId: 'javbus',
    pageInstanceId: 'test',
    stateControlsEnabled: true,
    getCollectionRegistry: () => ({}) as never,
    refreshStatuses: () => undefined,
    cardLayout: { schedule, update: () => undefined, dispose: () => undefined },
  } as unknown as InstallerContext;
  return { ctx, schedule };
}

function pageOf(root: HTMLElement): SitePage {
  return { bindings: { list: { root, filterExempt: false } }, snapshot: { kind: 'list' } } as unknown as SitePage;
}

describe('JavBus 列表功能接线', () => {
  let ratings: Record<string, number | undefined>;
  let sendMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    window.sessionStorage.clear();
    STATE.settings = makeSettings() as never;
    STATE.embyLibraryState = { entries: { 'ABC-001': [embyEntry('ABC-001')] }, updatedAt: 100 } as never;
    ratings = { 'ABC-001': 5, 'ABC-002': 3 };
    sendMessage = vi.fn(async (message: { type?: string; payload?: { id?: string } }) => {
      if (message?.type === 'DB:VIEWED_GET') {
        const rating = ratings[message.payload?.id ?? ''];
        return rating === undefined ? { success: true, record: null } : { success: true, record: { rating } };
      }
      return { success: true };
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
  });

  it('入库胶囊追加到信息区番号/日期之后，自成一组', () => {
    const waterfall = makeList([
      { code: 'ABC-001', title: 'ABC-001 样本' },
      { code: 'ABC-003', title: 'ABC-003 样本' },
    ]);
    const { ctx } = makeCtx();
    createJavbusListFeatures(ctx, makeSettings()).update(pageOf(waterfall));

    const span = waterfall.querySelector<HTMLElement>('.photo-info > span');
    const group = span?.querySelector('.emby-library-status-group');
    expect(group).not.toBeNull();
    // 组在番号/日期之后（信息区末尾），且是 span 的直接子节点
    expect(span?.lastElementChild).toBe(group);
    const pills = Array.from(group!.querySelectorAll('.emby-library-status-tag')).map(p => p.textContent);
    expect(pills).toEqual(['Emby已入库', 'Jellyfin未入库']);
    // ABC-003 无索引：两服务器均已配置 → 均「未入库」（「未添加」只在服务器类型未配置时出现）
    const span3 = waterfall.querySelectorAll<HTMLElement>('.photo-info > span')[1];
    const pills3 = Array.from(span3.querySelectorAll('.emby-library-status-tag')).map(p => p.textContent);
    expect(pills3).toEqual(['Emby未入库', 'Jellyfin未入库']);
  });

  it('热度特效：新种标记卡片写 data-popularity-level，无标记不写', () => {
    const waterfall = makeList([
      { code: 'ABC-001', title: '甲', tag: '昨日新種' },
      { code: 'ABC-002', title: '乙', tag: '今日新種' },
      { code: 'ABC-003', title: '丙' },
    ]);
    const { ctx } = makeCtx();
    createJavbusListFeatures(ctx, makeSettings()).update(pageOf(waterfall));
    const items = Array.from(waterfall.querySelectorAll<HTMLElement>('.item'));
    expect(items[0].getAttribute('data-popularity-level')).toBe('1');
    expect(items[1].getAttribute('data-popularity-level')).toBe('1');
    expect(items[2].hasAttribute('data-popularity-level')).toBe(false);
    // 样式单点注入
    expect(document.getElementById('x-javbus-feature-style')).not.toBeNull();
  });

  it('演员水印：标题匹配到订阅演员时渲染封面左下「订」绿徽', async () => {
    const waterfall = makeList([{ code: 'ABC-001', title: 'ちびっ子あなるせっくす 鳥羽いく' }]);
    const { ctx } = makeCtx();
    createJavbusListFeatures(ctx, makeSettings()).update(pageOf(waterfall));
    await flush();
    const cover = waterfall.querySelector<HTMLElement>('.photo-frame');
    const wm = cover?.querySelector('.x-actor-wm');
    expect(wm).not.toBeNull();
    expect(wm!.classList.contains('pos-bottom-left')).toBe(true);
    const badge = wm!.querySelector('.x-actor-badge');
    expect(badge?.textContent).toBe('订');
    expect(badge?.classList.contains('badge-green')).toBe(true);
  });

  it('排序行：三按钮、日期选中；切热度后按新种标记重排并记忆会话', async () => {
    const waterfall = makeList([
      { code: 'ABC-001', title: '丙' },
      { code: 'ABC-002', title: '乙', tag: '昨日新種' },
      { code: 'ABC-003', title: '甲', tag: '今日新種' },
    ]);
    const { ctx, schedule } = makeCtx();
    createJavbusListFeatures(ctx, makeSettings()).update(pageOf(waterfall));

    const row = document.querySelector('.x-javbus-sort-row');
    expect(row).not.toBeNull();
    expect(row!.parentElement).toBe(waterfall.parentElement);
    expect(row!.nextElementSibling).toBe(waterfall);
    const buttons = Array.from(row!.querySelectorAll<HTMLElement>('.x-javbus-sort-btn')).filter(b => b.dataset.sortLabel !== undefined);
    expect(buttons.map(b => b.dataset.sortLabel)).toEqual(['日期', '评分', '热度']);
    expect(buttons[0].classList.contains('is-selected')).toBe(true);

    // 切热度：今日新種(甲) → 昨日新種(乙) → 无标记(丙)
    buttons[2].click();
    await flush();
    expect(buttons[2].classList.contains('is-selected')).toBe(true);
    expect(buttons[0].classList.contains('is-selected')).toBe(false);
    const order = Array.from(waterfall.querySelectorAll<HTMLElement>('.item')).map(i => i.dataset.id);
    expect(order).toEqual(['ABC-003', 'ABC-002', 'ABC-001']);
    expect(window.sessionStorage.getItem('javbus-list-sort-mode')).toBe('hot');
    expect(schedule).toHaveBeenCalled();
  });

  it('排序·评分：按收藏评分降序，未评分垫底', async () => {
    const waterfall = makeList([
      { code: 'ABC-001', title: '评分5' },
      { code: 'ABC-002', title: '评分3' },
      { code: 'ABC-003', title: '无评分' },
    ]);
    const { ctx } = makeCtx();
    const handle = createJavbusListFeatures(ctx, makeSettings());
    handle.update(pageOf(waterfall));
    const row = document.querySelector('.x-javbus-sort-row');
    const buttons = Array.from(row!.querySelectorAll<HTMLElement>('.x-javbus-sort-btn')).filter(b => b.dataset.sortLabel !== undefined);
    buttons[1].click();
    await flush();
    const order = Array.from(waterfall.querySelectorAll<HTMLElement>('.item')).map(i => i.dataset.id);
    expect(order).toEqual(['ABC-001', 'ABC-002', 'ABC-003']);
  });

  it('主开关关闭：水印/排序/热度全部撤除，入库胶囊仍走资料库开关', () => {
    const waterfall = makeList([{ code: 'ABC-001', title: '鳥羽いく', tag: '昨日新種' }]);
    const settings = makeSettings();
    (settings.listEnhancement as { enabled: boolean }).enabled = false;
    const { ctx } = makeCtx();
    createJavbusListFeatures(ctx, settings).update(pageOf(waterfall));
    const item = waterfall.querySelector<HTMLElement>('.item');
    expect(item!.hasAttribute('data-popularity-level')).toBe(false);
    expect(item!.querySelector('.x-actor-wm')).toBeNull();
    expect(document.querySelector('.x-javbus-sort-row')).toBeNull();
    // 入库胶囊不受主开关压制
    expect(item!.querySelector('.emby-library-status-group')).not.toBeNull();
  });

  it('dispose 撤除排序行与样式', () => {
    const waterfall = makeList([{ code: 'ABC-001', title: '甲' }]);
    const { ctx } = makeCtx();
    const handle = createJavbusListFeatures(ctx, makeSettings());
    handle.update(pageOf(waterfall));
    expect(document.querySelector('.x-javbus-sort-row')).not.toBeNull();
    handle.dispose();
    expect(document.querySelector('.x-javbus-sort-row')).toBeNull();
    expect(document.getElementById('x-javbus-feature-style')).toBeNull();
  });
});