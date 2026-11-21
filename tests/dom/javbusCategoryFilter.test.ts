/** @file javbusCategoryFilter.test.ts @description WP-1 JavBus 类别黑名单：详情类别入库、列表卡可逆过滤与协议校验 @module tests/dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { parseSiteMovieRequest } from '../../apps/extension/src/shared/protocols/siteMovie';
import { changeLocalMovieChoice } from '../../apps/extension/src/features/workMetadata/automaticMovieState';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const card = (code: string) => `<div class="item" data-test-id="${code}"><a class="movie-box" href="/${code}"><div class="photo-frame"><img src="https://example.invalid/cover.jpg"></div><div class="photo-info"><span>${code} Fixture</span><date>${code}</date><date>2026-01-01</date></div></a></div>`;
const detail = () => `<div class="container"><h3>ABC-001 Synthetic detail</h3><div class="row movie">
  <div class="screencap"><a class="bigImage" href="/pics/cover/example.jpg"><img src="/pics/cover/example.jpg"></a></div>
  <div class="info"><p><span class="header">識別碼:</span> <span>ABC-001</span></p><p><span class="header">發行日期:</span> 2026-01-01</p><p><span class="header">類別:</span> <a class="genre" href="/genre/single_work">单人作品</a> <a class="genre" href="/genre/hd">高清</a></p></div>
</div></div>`;
const ref = (code: string) => ({ siteId: 'javbus', kind: 'movie', externalId: code });

interface Row { status: string; categories?: string[]; updatedAt: number }
let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
let rows: Map<string, Row>;
/** 与 localMovieService 本地分支同形：categories 仅在非空时出现在视图上（老记录零字段）。 */
function view(code: string) {
  const row = rows.get(code);
  if (!row) return { ref: ref(code), status: 'untracked', isFavorite: false, bindingRevision: 0, updatedAt: 0, authority: { kind: 'local' } };
  return { ref: ref(code), status: row.status, isFavorite: false, bindingRevision: 0, updatedAt: row.updatedAt, ...(row.categories?.length ? { categories: row.categories } : {}), authority: { kind: 'local' } };
}
const item = (code: string) => document.querySelector<HTMLElement>(`[data-test-id="${code}"]`)!;
const setStatusCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SITE_MOVIE:SET_STATUS');
const filterHost = () => document.querySelector<HTMLElement>('[data-site-movie-filter]');
async function tick() { await vi.advanceTimersByTimeAsync(20); }
function start() {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'javbus-category' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}

beforeEach(() => {
  vi.useFakeTimers(); rows = new Map();
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; ref?: { externalId: string }; refs?: Array<{ externalId: string }>; status?: string; categories?: string[] };
    if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: view(m.ref!.externalId) });
    else if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: m.refs!.map(r => view(r.externalId)) });
    else if (m.type === 'SITE_MOVIE:SET_STATUS') {
      // 模拟 changeLocalMovieChoice 捎带语义：带 categories 才覆盖，缺省保留旧值。
      const previous = rows.get(m.ref!.externalId);
      rows.set(m.ref!.externalId, { status: m.status!, ...(m.categories ? { categories: [...m.categories] } : previous?.categories ? { categories: [...previous.categories] } : {}), updatedAt: 1 });
      callback?.({ success: true, movie: view(m.ref!.externalId) });
    } else callback?.({ success: true });
  });
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => {
    (globalThis as { __siteListener?: unknown }).__siteListener = fn;
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
  (globalThis as { __siteListener?: unknown }).__siteListener = undefined;
  history.replaceState(null, '', '/'); document.body.replaceChildren();
});

describe('JavBus 详情类别入库', () => {
  it('进入作品页自动录入把 genres 实体 externalId 随 SET_STATUS 捎带写入', async () => {
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start(); await tick();
    expect(setStatusCalls()).toHaveLength(1);
    expect(setStatusCalls()[0][0]).toMatchObject({ type: 'SITE_MOVIE:SET_STATUS', ref: ref('ABC-001'), status: 'browsed', categories: ['hd', 'single_work'] });
    expect(rows.get('ABC-001')?.categories).toEqual(['hd', 'single_work']);
  });
});

describe('JavBus 列表类别过滤', () => {
  beforeEach(() => {
    rows.set('ABC-001', { status: 'browsed', categories: ['uncensored'], updatedAt: 1 });
    rows.set('XYZ-002', { status: 'viewed', updatedAt: 1 }); // 老记录：无 categories 字段
    settings.listEnhancement.categoryFilter = { enabled: true, black: ['uncensored'] };
    document.body.innerHTML = `<div id="waterfall">${card('ABC-001')}${card('XYZ-002')}</div>`;
    history.replaceState(null, '', '/');
  });
  it('命中黑名单的卡隐藏并触发重排；缺类别的老记录不误伤', async () => {
    start(); await tick();
    expect(item('ABC-001').style.display).toBe('none');
    expect(item('ABC-001').hasAttribute('data-site-movie-filter-hidden')).toBe(true);
    expect(item('XYZ-002').style.display).not.toBe('none');
    const summary = filterHost()?.shadowRoot?.querySelector<HTMLElement>('[role="status"]');
    expect(summary?.getAttribute('title')).toBe('类别黑名单');
  });
  it('总开关关闭后同类别不隐藏', async () => {
    settings.listEnhancement.categoryFilter = { enabled: false, black: ['uncensored'] };
    start(); await tick();
    expect(item('ABC-001').style.display).not.toBe('none');
    expect(filterHost()).toBeNull();
  });
  it('JavDB 字典 entryKey 形态与 JavBus slug 不相交，勾选非本站值零误伤', async () => {
    settings.listEnhancement.categoryFilter = { enabled: true, black: ['c4=17'] };
    start(); await tick();
    expect(item('ABC-001').style.display).not.toBe('none');
  });
  it('运行中关闭开关（settings-updated）即时恢复卡片', async () => {
    start(); await tick();
    expect(item('ABC-001').style.display).toBe('none');
    settings.listEnhancement.categoryFilter = { enabled: false, black: ['uncensored'] };
    (globalThis as { __siteListener?: (msg: { type: string; settings?: typeof settings }) => void }).__siteListener?.({ type: 'settings-updated', settings });
    await tick();
    expect(item('ABC-001').style.display).not.toBe('none');
  });
});

describe('SITE_MOVIE 协议类别字段校验', () => {
  const base = { ref: ref('ABC-001'), expectedBindingRevision: 0 };
  it('SET_STATUS/SET_FAVORITE/SET_LIST 接受合法 categories', () => {
    expect(parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ...base, status: 'browsed', categories: ['hd'] })).toMatchObject({ categories: ['hd'] });
    expect(parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_FAVORITE', ...base, isFavorite: true, categories: [] })).toMatchObject({ categories: [] });
    expect(parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_LIST', ...base, listId: 'l1', included: true, categories: ['a'] })).toMatchObject({ categories: ['a'] });
  });
  it('非法 categories 拒绝：非数组/含空串/超 128/重复/超 256 项', () => {
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ...base, status: 'browsed', categories: 'hd' })).toThrow('影片類別參數無效');
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ...base, status: 'browsed', categories: ['hd', ''] })).toThrow('影片類別參數無效');
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ...base, status: 'browsed', categories: ['x'.repeat(129)] })).toThrow('影片類別參數無效');
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ...base, status: 'browsed', categories: ['hd', 'hd'] })).toThrow('影片類別參數無效');
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ...base, status: 'browsed', categories: Array.from({ length: 257 }, (_, i) => `g${i}`) })).toThrow('影片類別參數無效');
  });
  it('GET 不接受 categories（字段白名单只放写操作）', () => {
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:GET', ref: ref('ABC-001'), categories: ['hd'] })).toThrow('影片参数无效');
  });
});

describe('changeLocalMovieChoice 类别捎带', () => {
  const record = (code: string, categories?: string[]) => ({ key: siteMovieKey(ref(code)), schemaVersion: 1 as const, ref: ref(code), status: 'untracked' as const, updatedAt: 0, bindingRevision: 0, ...(categories ? { categories } : {}) });
  it('带字段覆盖、缺省保留旧值、空数组显式清空、身份不符不写', () => {
    const previous = record('ABC-001', ['hd']);
    const set = (categories?: string[]) => changeLocalMovieChoice(previous, { type: 'SITE_MOVIE:SET_STATUS', ref: ref('ABC-001'), status: 'viewed', expectedBindingRevision: 0, ...(categories ? { categories } : {}) }, 5);
    expect(set(['uncensored']).categories).toEqual(['uncensored']);
    expect(set().categories).toEqual(['hd']);
    expect(changeLocalMovieChoice(previous, { type: 'SITE_MOVIE:SET_STATUS', ref: ref('ABC-001'), status: 'viewed', expectedBindingRevision: 0, categories: [] }, 5).categories).toEqual([]);
    const other = { ...previous, key: siteMovieKey(ref('OTHER-1')) };
    expect(changeLocalMovieChoice(other, { type: 'SITE_MOVIE:SET_STATUS', ref: ref('ABC-001'), status: 'viewed', expectedBindingRevision: 0, categories: ['hd'] }, 5).categories).toEqual(['hd']);
  });
});
