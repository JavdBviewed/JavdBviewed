// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const { getSettings, addOfflineDownload, showToast } = vi.hoisted(() => ({
  getSettings: vi.fn(), addOfflineDownload: vi.fn(), showToast: vi.fn(),
}));
vi.mock('../../utils/storage', () => ({ getSettings }));
vi.mock('./openlistClient', () => ({ addOfflineDownload }));
vi.mock('../../platform/browser/toast', () => ({ showToast }));

import { initOpenListPush } from './content';
import { createUnifiedMagnetItem } from '../magnets/ui/unifiedMagnetItem';
import { getStatusFaviconOverlay } from '../videoStatus/statusFaviconOverlay';

describe('OpenList magnet push button', () => {
  afterEach(() => { document.body.innerHTML = ''; vi.clearAllMocks(); });

  it('keeps the button absent until an OpenList server and token are configured', async () => {
    document.body.innerHTML = '<div id="magnets-content"><div class="item"><a href="magnet:?xt=abc">file</a></div></div>';
    getSettings.mockResolvedValue({ openlist: { baseUrl: 'http://nas.local', token: '' } });
    await initOpenListPush();
    expect(document.querySelector('.openlist-push-btn')).toBeNull();
    const laterRow = document.createElement('div');
    laterRow.className = 'item';
    laterRow.innerHTML = '<a href="magnet:?xt=later">later</a>';
    document.querySelector('#magnets-content')?.append(laterRow);
    await Promise.resolve();
    expect(laterRow.querySelector('.openlist-push-btn')).toBeNull();
    expect(addOfflineDownload).not.toHaveBeenCalled();
  });

  it('pushes the selected magnet and reports the task ID or the server error', async () => {
    document.body.innerHTML = '<div id="magnets-content"><div class="item"><a href="magnet:?xt=abc">file</a><div class="buttons"></div></div></div>';
    getSettings.mockResolvedValue({ openlist: { baseUrl: 'http://nas.local', token: 'key', path: '/movies', tool: 'aria2' } });
    addOfflineDownload.mockResolvedValueOnce({ success: true, tasks: [{ id: 't-1' }] });
    await initOpenListPush();
    const button = document.querySelector<HTMLButtonElement>('.openlist-push-btn');
    expect(button).not.toBeNull();
    button?.click();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining('t-1'), 'success'));
    expect(addOfflineDownload).toHaveBeenCalledWith({
      baseUrl: 'http://nas.local', token: 'key', path: '/movies', tool: 'aria2', urls: ['magnet:?xt=abc'],
    });

    addOfflineDownload.mockResolvedValueOnce({ success: false, message: 'permission denied' });
    button?.click();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('permission denied', 'error'));
  });

  it('推送期间与失败时切标签图标临时态，成功后恢复记录状态', async () => {
    document.body.innerHTML = '<div id="magnets-content"><div class="item"><a href="magnet:?xt=abc">file</a><div class="buttons"></div></div></div>';
    getSettings.mockResolvedValue({ openlist: { baseUrl: 'http://nas.local', token: 'key' } });
    await initOpenListPush();
    const button = document.querySelector<HTMLButtonElement>('.openlist-push-btn');
    expect(button).not.toBeNull();

    let resolvePush: ((value: { success: boolean; tasks: unknown[] }) => void) | undefined;
    addOfflineDownload.mockReturnValueOnce(new Promise((resolve) => {
      resolvePush = resolve;
    }));
    button?.click();
    await vi.waitFor(() => expect(getStatusFaviconOverlay()).toBe('pushPending'));
    resolvePush?.({ success: true, tasks: [] });
    await vi.waitFor(() => expect(getStatusFaviconOverlay()).toBeNull());

    addOfflineDownload.mockResolvedValueOnce({ success: false, message: 'boom' });
    button?.click();
    await vi.waitFor(() => expect(getStatusFaviconOverlay()).toBe('pushFailed'));
  });

  it('uses current settings for each new push so disabling cleanup takes effect on open tabs', async () => {
    document.body.innerHTML = '<div id="magnets-content"><div class="item"><a href="magnet:?xt=abc">file</a></div></div>';
    getSettings.mockResolvedValue({ openlist: { baseUrl: 'http://nas.local', token: 'key', path: '/movies', tool: '115 Open', deletePolicy: 'delete_on_upload_succeed' } });
    addOfflineDownload.mockResolvedValue({ success: true, tasks: [] });
    await initOpenListPush();
    getSettings.mockResolvedValue({ openlist: { baseUrl: 'http://nas.local', token: 'key', path: '/movies', tool: '115 Open' } });
    document.querySelector<HTMLButtonElement>('.openlist-push-btn')!.click();
    await vi.waitFor(() => expect(addOfflineDownload).toHaveBeenCalled());
    expect(addOfflineDownload.mock.lastCall?.[0].deletePolicy).toBeUndefined();
  });

  it('adds OpenList beside 115 on dynamic search results after the detail page was initialized', async () => {
    getSettings.mockResolvedValue({ openlist: { baseUrl: 'http://nas.local', token: 'key' } });
    addOfflineDownload.mockResolvedValue({ success: true, tasks: [] });
    document.body.innerHTML = '<div id="magnets-content"></div>';
    await initOpenListPush();
    const row = createUnifiedMagnetItem({
      name: 'ABC-123', magnet: 'magnet:?xt=urn:btih:abc', size: '1 GB', sizeBytes: 1,
      date: '2026-11-06', source: 'JavDB', hasSubtitle: false,
    }, 0, { copyMagnet: vi.fn(), push115: vi.fn() });
    document.querySelector('#magnets-content')?.append(row);
    await vi.waitFor(() => expect(row.querySelectorAll('.openlist-push-btn')).toHaveLength(1));
    await initOpenListPush();
    expect(row.querySelectorAll('.drive115-push-btn')).toHaveLength(1);
    expect(row.querySelectorAll('.openlist-push-btn')).toHaveLength(1);
    row.querySelector<HTMLButtonElement>('.openlist-push-btn')?.click();
    await vi.waitFor(() => expect(addOfflineDownload).toHaveBeenCalledWith(expect.objectContaining({
      urls: ['magnet:?xt=urn:btih:abc'],
    })));
  });

  it('pushes the raw ed2k link for ed2k-only rows', async () => {
    const ed2k = 'ed2k://|file|ABC-123.mp4|2147483648|0123456789ABCDEF0123456789ABCDEF|/';
    document.body.innerHTML = `<div id="magnets-content"><div class="item"><a href="${ed2k}">ed2k</a><div class="buttons"></div></div></div>`;
    getSettings.mockResolvedValue({ openlist: { baseUrl: 'http://nas.local', token: 'key', path: '/movies', tool: 'aria2' } });
    addOfflineDownload.mockResolvedValue({ success: true, tasks: [] });
    await initOpenListPush();
    const button = document.querySelector<HTMLButtonElement>('.openlist-push-btn');
    expect(button).not.toBeNull();
    button?.click();
    await vi.waitFor(() => expect(addOfflineDownload).toHaveBeenCalledWith(expect.objectContaining({ urls: [ed2k] })));
  });

  it('offers a separate ed2k push button for dual magnet+ed2k rows', async () => {
    const ed2k = 'ed2k://|file|ABC-123.mp4|2147483648|0123456789ABCDEF0123456789ABCDEF|/';
    document.body.innerHTML = `<div id="magnets-content"><div class="item">
      <a href="magnet:?xt=urn:btih:abc">magnet</a>
      <a href="${ed2k}">ed2k</a>
      <div class="buttons"></div>
    </div></div>`;
    getSettings.mockResolvedValue({ openlist: { baseUrl: 'http://nas.local', token: 'key', path: '/movies', tool: 'aria2' } });
    addOfflineDownload.mockResolvedValue({ success: true, tasks: [] });
    await initOpenListPush();
    expect(document.querySelectorAll('.openlist-push-btn')).toHaveLength(2);
    document.querySelector<HTMLButtonElement>('.jdb-ed2k-openlist-btn')?.click();
    await vi.waitFor(() => expect(addOfflineDownload).toHaveBeenCalledWith(expect.objectContaining({ urls: [ed2k] })));
    // 重复初始化不应再加按钮
    await initOpenListPush();
    expect(document.querySelectorAll('.openlist-push-btn')).toHaveLength(2);
  });
});
