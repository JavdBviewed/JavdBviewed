/**
 * @file siteMovieStatusRuntime.test.ts
 * @description JavBus真实入口的本地状态交互与页面生命周期
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { statusUpdatedEcho } from '../../apps/extension/src/shared/protocols/siteMovie';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
const detail = (code = 'ABC-001') => `<div class="container"><h3>${code} Test movie</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> <span>${code}</span></p></div></div></div>`;
let dispose: (() => void) | undefined;
let status = 'untracked';
let favorite = false;
let failSave = false;
const panel = () => document.querySelector('[data-site-movie-status]')?.shadowRoot;
const button = (value: string) => panel()?.querySelector<HTMLButtonElement>(`[data-status="${value}"]`);
const panelReads = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SITE_MOVIE:GET').length;
const notice = () => panel()?.querySelector('[role="status"]')?.textContent ?? '';
const retryButton = () => [...(panel()?.querySelectorAll('button') ?? [])].find(el => el.textContent === '重新读取');
/** 生产装配回环替身：写类请求按后台同一入口 statusUpdatedEcho 决定回包形状，不手抄标志。
 *  media=unavailable 只为让「重新读取」按钮可见可点（渲染条件见面板 render），不参与本用例判据。 */
function echoAssembly() {
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (message.type === 'SITE_MOVIE:SET_STATUS') status = message.status;
    else if (message.type === 'SITE_MOVIE:SET_FAVORITE') favorite = message.isFavorite;
    else if (message.type !== 'SITE_MOVIE:GET') { callback?.({ success: true, heads: [] }); return; }
    callback?.({ success: true, ...statusUpdatedEcho(message.type), movie: { ref: message.ref, status, isFavorite: favorite, authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 1, media: { state: 'unavailable' } } });
  });
}
async function tick() { await vi.advanceTimersByTimeAsync(0); }
function start() {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'test' });
  if (target.kind !== 'site') throw new Error('Expected JavBus page');
  dispose = startSiteContent(settings, target);
}
beforeEach(() => {
  vi.useFakeTimers(); status = 'untracked'; favorite = false; failSave = false;
  history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (['SITE_MOVIE:SET_STATUS', 'SITE_MOVIE:SET_FAVORITE'].includes(message.type) && failSave) { callback?.({ success: false, error: '保存失败，请重试' }); return; }
    if (message.type === 'SITE_MOVIE:SET_STATUS') status = message.status;
    if (message.type === 'SITE_MOVIE:SET_FAVORITE') favorite = message.isFavorite;
    callback?.({ success: true, movie: { ref: message.ref, status, isFavorite: favorite, authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 1 } });
  });
});
afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); history.replaceState(null, '', '/'); });
describe('JavBus local status flow', () => {
  it('shows local status, persists an explicit action and reads it after remount', async () => {
    start(); await tick();
    expect(button('want')).toBeDefined(); expect(button('want')?.disabled).toBe(false);
    button('want')?.click(); await tick();
    expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
    expect(panel()?.textContent).toContain('已保存');
    dispose?.(); document.body.innerHTML = detail(); start(); await tick();
    expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
  });
  // 缺失覆盖补写（2026-12-04）：本页写成功会经装配层 onStatusUpdated → refreshStatuses 排上一次自触发重读，
  // 旧实现在那次重读里无条件清空提示，「已保存」当场被擦掉，详情页看不到保存确认。
  // 退回该实现本用例必红（回环仍跑但文案被擦）；把清空整段删掉则末条断言必红（旧提示粘住）。
  it('keeps the save confirmation across the self-triggered refresh wired by the production assembly', async () => {
    echoAssembly();
    start(); await tick();
    const mountedReads = panelReads();
    button('want')?.click(); await tick(); await tick();
    expect(panelReads()).toBeGreaterThan(mountedReads); // 回环确实跑到了：写成功后本页又重读了一次
    expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
    expect(notice()).toBe('已保存');
    retryButton()?.click(); await tick(); await tick(); // 手动「重新读取」不在豁免内：旧提示必须清掉
    expect(notice()).toBe('');
    button('viewed')?.click(); await tick(); await tick(); // 豁免是每轮写各挂一次，不是一次性烧掉
    expect(notice()).toBe('已保存');
  });
  it('keeps the failure notice across a refresh queued while the save is in flight', async () => {
    let saveReply: ((value: unknown) => void) | undefined;
    let listener: ((message: { type: string }) => void) | undefined;
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(callback => { listener = callback; });
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
      if (message.type === 'SITE_MOVIE:SET_STATUS') { saveReply = callback; return; } // 写入悬着不回，制造"在途"
      if (message.type === 'SITE_MOVIE:GET') {
        callback?.({ success: true, movie: { ref: message.ref, status: 'want', isFavorite: false, authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 1, media: { state: 'unavailable' } } });
        return;
      }
      callback?.({ success: true, heads: [] });
    });
    start(); await tick();
    button('viewed')?.click(); await tick();
    listener?.({ type: 'SITE_MOVIE:CHANGED' });          // 写入在途时排上一次自触发重读
    saveReply?.({ success: false, error: '保存失败，请重试' }); // 失败落地
    await tick(); await tick(); await tick();
    expect(notice()).toBe('保存失败，请重试');                 // 修复前：这次重读会把失败原因擦干净
    retryButton()?.click(); await tick(); await tick();
    expect(notice()).toBe('');                            // 手动重读仍然清掉旧提示
  });

  it('does not claim success or replace the selected state when storage rejects', async () => {
    status = 'want'; start(); await tick(); failSave = true;
    button('viewed')?.click(); await tick();
    expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('viewed')?.getAttribute('aria-pressed')).toBe('false');
    expect(panel()?.textContent).toContain('保存失败');
    expect(button('viewed')?.disabled).toBe(false);
  });
  it('keeps a single panel on metadata changes without including extension text in the title', async () => {
    start(); await tick();
    document.querySelector('h3')?.append(' updated'); await tick();
    expect(document.querySelectorAll('[data-site-movie-status]')).toHaveLength(1);
    expect(document.querySelector('h3')?.textContent).toBe('ABC-001 Test movie updated');
  });
  it('removes controls immediately when the route no longer describes the current detail', async () => {
    start(); await tick(); expect(panel()).toBeTruthy();
    history.pushState(null, '', '/XYZ-002'); window.dispatchEvent(new PopStateEvent('popstate')); await tick();
    expect(panel()).toBeUndefined();
    document.body.innerHTML = detail('XYZ-002'); await tick();
    expect(panel()).toBeTruthy();
  });
  it('refreshes after an invalidation arrives during an older read', async () => {
    let listener: ((message: { type: string }) => void) | undefined;
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(callback => { listener = callback; });
    let firstReply: ((value: unknown) => void) | undefined; let reads = 0;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
      if (reads++ === 0) { firstReply = callback; return; }
      callback?.({ success: true, movie: { ref: message.ref, status: 'viewed', authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 2 } });
    });
    start(); listener?.({ type: 'SITE_MOVIE:CHANGED' });
    firstReply?.({ success: true, movie: { status: 'want', authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 1 } });
    await tick();
    expect(button('viewed')?.getAttribute('aria-pressed')).toBe('true');
  });
  it('releases controls and ignores late read results after page disposal', async () => {
    let reply: ((value: unknown) => void) | undefined;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((_message, callback) => { reply = callback; });
    start(); expect(panel()).toBeTruthy(); dispose?.(); reply?.({ success: true, movie: { status: 'viewed', authority: { kind: 'local' } } }); await tick();
    expect(panel()).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });
});

it('renders shared info as text and clears it when the source becomes independent', async () => {
  let bound = true;
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (!message.type.startsWith('SITE_MOVIE:')) { callback?.({ success: true, heads: [] }); return; }
    if (message.type === 'SITE_MOVIE:UNBIND') bound = false;
    callback?.({ success: true, movie: { ref: message.ref, status: 'want', bindingRevision: bound ? 1 : 2, updatedAt: 1,
      authority: bound ? { kind: 'legacy', legacyRecordId: 'old', title: 'Existing' } : { kind: 'local' },
      ...(bound ? { shared: { isFavorite: true, tags: ['tag'], userTags: ['mine'], notes: '<img src=x onerror=alert(1)>', userRating: 4 }, media: { state: 'ready', inLibrary: true, realWatched: false, pinned: { realWatched: false } } } : {}) } });
  });
  start(); await tick();
  expect(panel()?.textContent).toContain('已收藏'); expect(panel()?.textContent).toContain('mine');
  expect(panel()?.textContent).toContain('<img src=x onerror=alert(1)>'); expect(panel()?.querySelector('img')).toBeNull();
  expect(panel()?.textContent).toContain('已入库'); expect(panel()?.textContent).toContain('真实已看标记已手动关闭');
  [...panel()!.querySelectorAll('button')].find(el => el.textContent === '解除关联')?.click(); await tick();
  expect(panel()?.textContent).not.toContain('mine'); expect(panel()?.textContent).not.toContain('已入库');
});
it('shows unavailable media separately and still allows successful status operations', async () => {
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (!message.type.startsWith('SITE_MOVIE:')) { callback?.({ success: true, heads: [] }); return; }
    callback?.({ success: true, movie: { ref: message.ref, status: message.status ?? 'want', bindingRevision: 1, updatedAt: 1,
      authority: { kind: 'legacy', legacyRecordId: 'old' }, shared: { isFavorite: false, tags: [], userTags: [] }, media: { state: 'unavailable' } } });
  });
  start(); await tick(); expect(panel()?.textContent).toContain('媒体状态暂时无法读取');
  button('viewed')?.click(); await tick(); expect(panel()?.textContent).toContain('已保存');
  expect(button('viewed')?.getAttribute('aria-pressed')).toBe('true');
  expect(panel()?.textContent).not.toContain('当前未命中媒体库');
});
it('re-reads media after an index change arriving during an older read', async () => {
  let changed: ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void) | undefined;
  vi.mocked(chrome.storage.onChanged.addListener).mockImplementation(fn => { changed = fn; });
  let reply: ((value: unknown) => void) | undefined;
  let reads = 0;
  const movie = (inLibrary: boolean) => ({ status: 'want', authority: { kind: 'legacy', legacyRecordId: 'old' }, bindingRevision: 1, updatedAt: 1, media: { state: 'ready', inLibrary, realWatched: false } });
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (message.type !== 'SITE_MOVIE:GET') { callback?.({ success: true, heads: [] }); return; }
    if (reads++ === 0) reply = callback; else callback?.({ success: true, movie: movie(false) });
  });
  start(); changed?.({ local_media_library_state: { newValue: { version: 1, updatedAt: 2, entries: [] } } }, 'local');
  reply?.({ success: true, movie: movie(true) }); await tick();
  expect(reads).toBe(2); expect(panel()?.textContent).toContain('当前未命中媒体库'); expect(panel()?.textContent).not.toContain('已入库');
  dispose?.(); expect(chrome.storage.onChanged.removeListener).toHaveBeenCalledWith(changed);
});

it('favorites are independent, survive remount and retain their state on a failed save', async () => {
  status = 'viewed'; start(); await tick();
  panel()?.querySelector<HTMLButtonElement>('[data-favorite]')?.click(); await tick();
  expect(panel()?.querySelector('[data-favorite]')?.getAttribute('aria-pressed')).toBe('true');
  expect(button('viewed')?.getAttribute('aria-pressed')).toBe('true');
  dispose?.(); document.body.innerHTML = detail(); start(); await tick();
  expect(panel()?.querySelector('[data-favorite]')?.getAttribute('aria-pressed')).toBe('true');
  failSave = true; panel()?.querySelector<HTMLButtonElement>('[data-favorite]')?.click(); await tick();
  expect(panel()?.querySelector('[data-favorite]')?.getAttribute('aria-pressed')).toBe('true');
  expect(panel()?.textContent).toContain('保存失败');
});

it('keeps displayed actions usable during a refresh and ignores its late response after unlink', async () => {
  let invalidate: ((message: { type: string }) => void) | undefined;
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(callback => { invalidate = callback; });
  let pendingRead: ((value: unknown) => void) | undefined;
  let reads = 0; let unlinks = 0;
  const linked = { status: 'browsed', bindingRevision: 1, updatedAt: 1, authority: { kind: 'legacy', legacyRecordId: 'old', title: 'Existing' } };
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (message.type === 'SITE_MOVIE:GET') {
      if (reads++ === 0) callback?.({ success: true, movie: linked });
      else pendingRead = callback;
    } else if (message.type === 'SITE_MOVIE:UNBIND') {
      unlinks += 1;
      expect(message.expectedBindingRevision).toBe(1);
      callback?.({ success: true, movie: { status: 'want', bindingRevision: 2, updatedAt: 2, authority: { kind: 'local' } } });
    } else callback?.({ success: true, heads: [] });
  });
  start(); await tick();
  const unlink = [...(panel()?.querySelectorAll('button') ?? [])].find(value => value.textContent === '解除关联');
  invalidate?.({ type: 'SITE_MOVIE:CHANGED' }); await tick();
  expect(pendingRead).toBeTypeOf('function');
  expect(unlink?.disabled).toBe(false);
  unlink?.click(); await tick();
  expect(unlinks).toBe(1);
  expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
  pendingRead?.({ success: true, movie: linked }); await tick();
  expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
  expect(panel()?.textContent).not.toContain('共用已有记录');
  expect(panel()?.textContent).toContain('已保存');
});

it('keeps a list result when an earlier passive state read returns later', async () => {
  let invalidate: ((message: { type: string }) => void) | undefined;
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(callback => { invalidate = callback; });
  let pendingRead: ((value: unknown) => void) | undefined; let reads = 0;
  const base = { ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, status: 'want', bindingRevision: 0, updatedAt: 1, authority: { kind: 'local' }, listIds: [] };
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (message.type === 'SITE_MOVIE:GET') {
      if (reads++ === 0) callback?.({ success: true, movie: base }); else pendingRead = callback;
    } else if (message.type === 'SITE_MOVIE:GET_LISTS') callback?.({ success: true, movie: base, lists: [{ id: 'one', name: 'One' }] });
    else if (message.type === 'SITE_MOVIE:SET_LIST') callback?.({ success: true, movie: { ...base, updatedAt: 2, listIds: ['one'] } });
    else callback?.({ success: true, heads: [] });
  });
  start(); await tick();
  const picker = panel()?.querySelector('[data-site-movie-lists]')?.shadowRoot;
  picker?.querySelector<HTMLButtonElement>('button')?.click(); await tick();
  invalidate?.({ type: 'SITE_MOVIE:CHANGED' }); await tick();
  picker?.querySelector<HTMLInputElement>('input')?.click(); await tick();
  expect(picker?.querySelector<HTMLInputElement>('input')?.checked).toBe(true);
  pendingRead?.({ success: true, movie: base }); await tick();
  expect(picker?.querySelector<HTMLInputElement>('input')?.checked).toBe(true);
});
