/**
 * @file homeVaultRate.test.ts
 * @description 首页「入库率」渲染测试：有数据时填数字/细条/来源；读取失败时显示 — 且不影响其它概览
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadStatsMock, loadVaultMock } = vi.hoisted(() => ({
  loadStatsMock: vi.fn(),
  loadVaultMock: vi.fn(),
}));

vi.mock('../../apps/extension/src/dashboard/dbClient', () => ({
  ensureBackgroundReady: vi.fn(async () => {}),
}));

vi.mock('../../apps/extension/src/dashboard/home/homeStatsSnapshot', () => ({
  loadHomeStatsSnapshot: loadStatsMock,
}));

vi.mock('../../apps/extension/src/dashboard/home/homeVaultStats', () => ({
  loadHomeVaultStats: loadVaultMock,
}));

import { initHomeSectionsOverview } from '../../apps/extension/src/dashboard/home/overview';

function mountHome(): void {
  document.body.innerHTML = `
    <div id="homeHeroTotal"></div>
    <div id="homeHeroSnapshot"></div>
    <div id="homeHeroViewed"></div>
    <div id="homeHeroBrowsed"></div>
    <div id="homeHeroWant"></div>
    <div id="homeHeroLast7"></div>
    <div id="homeRecordsStatsContainer"></div>
    <div id="homeActorsStatsContainer"></div>
    <div id="homeNewWorksStatsContainer"></div>
    <div id="homeVaultRate"></div>
    <div id="homeVaultNote"></div>
    <div class="home-vault-bar"><div id="homeVaultBar"></div></div>
    <div id="homeVaultSource"></div>
  `;
}

beforeEach(() => {
  loadStatsMock.mockResolvedValue({
    viewedStats: { total: 1284, byStatus: { viewed: 10, browsed: 2, want: 3 }, last7Days: 4 },
    actorsStats: { total: 6, bySite: { javdb: 6 } },
    newWorksStats: { total: 5, unread: 3, today: 1, week: 5 },
  });
  loadVaultMock.mockReset();
});

describe('home vault rate', () => {
  it('有数据时写入入库率、说明、细条宽度与来源', async () => {
    loadVaultMock.mockResolvedValue({
      total: 1284,
      inLibrary: 812,
      notInLibrary: 472,
      rate: 63,
      sources: [
        { label: 'Emby/Jellyfin', count: 716 },
        { label: '115 网盘', count: 96 },
        { label: '本机文件', count: 12 },
      ],
    });
    mountHome();
    await initHomeSectionsOverview();

    expect(document.getElementById('homeVaultRate')?.textContent).toBe('63%');
    expect(document.getElementById('homeVaultNote')?.textContent).toBe('已入库 812 · 未入库 472 · 全库 1284 部');
    expect(document.getElementById('homeVaultBar')?.style.width).toBe('63%');
    expect(document.getElementById('homeVaultSource')?.textContent).toBe('来源：Emby/Jellyfin 716 · 115 网盘 96 · 本机文件 12');
    expect(loadVaultMock).toHaveBeenCalledWith(1284);
    expect(document.getElementById('homeHeroTotal')?.textContent).toBe('1284');
  });

  it('读取失败时显示 — 且总记录照常渲染', async () => {
    loadVaultMock.mockRejectedValue(new Error('boom'));
    mountHome();
    await initHomeSectionsOverview();

    expect(document.getElementById('homeVaultRate')?.textContent).toBe('—');
    expect(document.getElementById('homeVaultNote')?.textContent).toBe('已入库 — · 未入库 — · 全库 — 部');
    expect(document.getElementById('homeVaultBar')?.style.width).toBe('0%');
    expect(document.getElementById('homeHeroTotal')?.textContent).toBe('1284');
  });

  it('页面上没有入库率节点时不加载入库数据', async () => {
    mountHome();
    document.getElementById('homeVaultRate')?.remove();
    document.getElementById('homeVaultNote')?.remove();
    await initHomeSectionsOverview();
    expect(loadVaultMock).not.toHaveBeenCalled();
  });
});
