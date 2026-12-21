/**
 * @file actorStatsRuntime.test.ts
 * @description actor stats runtime 测试
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderActorStats } from '../../apps/extension/src/dashboard/tabs/actors/statsRuntime';

function renderControls() {
  document.body.innerHTML = `
    <input id="actorSearchInput" value="keyword">
    <select id="actorGenderFilter"><option value=""></option><option value="female"></option><option value="male"></option></select>
    <select id="actorCategoryFilter"><option value=""></option><option value="censored"></option><option value="uncensored"></option></select>
    <select id="actorStatusFilter"><option value="all"></option><option value="exclude"></option><option value="only"></option></select>
    <div id="actorSiteGroupSwitch"></div>
    <select id="actorSortSelect"><option value="name_asc"></option><option value="updatedAt_desc"></option></select>
    <div id="actorStatsContainer"></div>
  `;
  return document.getElementById('actorStatsContainer')!;
}

describe('actor stats runtime', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('renders stats and applies filter state on card click', () => {
    const container = renderControls();
    const onFilterSelected = vi.fn();
    const loadActors = vi.fn();

    renderActorStats(container, {
      total: 8,
      byGender: { female: 5, male: 3 },
      byCategory: { censored: 4, uncensored: 2 },
      blacklisted: 1,
      recentlyAdded: 2,
    }, { onFilterSelected, loadActors });

    expect(container.querySelector('[data-filter="female"] .stat-value')?.textContent).toBe('5');
    container.querySelector<HTMLElement>('[data-filter="female"]')?.click();

    expect((document.getElementById('actorSearchInput') as HTMLInputElement).value).toBe('');
    expect((document.getElementById('actorGenderFilter') as HTMLSelectElement).value).toBe('female');
    expect((document.getElementById('actorStatusFilter') as HTMLSelectElement).value).toBe('all');
    expect(onFilterSelected).toHaveBeenCalledWith({
      query: '',
      genderFilter: 'female',
      categoryFilter: '',
      blacklistFilter: 'all',
      site: '',
      recentlyAddedOnly: false,
    });
    expect(loadActors).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-filter="female"]')?.classList.contains('active')).toBe(true);
    // 属性卡的 690 是全库女性，点下去不再偷偷保留 JP-AV 或排除拉黑。
    expect(document.querySelector('#actorSiteGroupSwitch [data-site-group="jp-av"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('#actorSiteGroupSwitch [data-site-group="av-live"]')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('applies recently added filter and sort state', () => {
    const container = renderControls();
    const onFilterSelected = vi.fn();

    renderActorStats(container, {
      total: 1,
      byGender: {},
      byCategory: {},
      blacklisted: 0,
      recentlyAdded: 1,
    }, { onFilterSelected, loadActors: vi.fn() });

    container.querySelector<HTMLElement>('[data-filter="recentlyAdded"]')?.click();

    expect((document.getElementById('actorSortSelect') as HTMLSelectElement).value).toBe('updatedAt_desc');
    expect(onFilterSelected).toHaveBeenCalledWith({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'all',
      site: '',
      recentlyAddedOnly: true,
      sortBy: 'updatedAt',
      order: 'desc',
    });
  });

});

// 两张卡各切各的视图，且下拉跟着走
describe('actor stats 站点卡', () => {
  it('点站点卡切到那个站点的视图并同步下拉', () => {
    const container = renderControls();
    const onFilterSelected = vi.fn();

    renderActorStats(container, {
      total: 10,
      bySite: { javdb: 8, stripchat: 2 },
      byGender: {},
      byCategory: {},
      blacklisted: 0,
      recentlyAdded: 0,
    }, { onFilterSelected, loadActors: vi.fn() });

    expect(container.querySelector('[data-filter="javdb"] .stat-value')?.textContent).toBe('8');
    expect(container.querySelector('[data-filter="stripchat"] .stat-value')?.textContent).toBe('2');

    container.querySelector<HTMLElement>('[data-filter="stripchat"]')?.click();

    expect(onFilterSelected).toHaveBeenCalledWith(expect.objectContaining({ site: 'stripchat' }));
    // 点的是 StripChat 这张站点卡，控件落到它所属的类别 AV-LIVE 上
    const liveButton = document.querySelector<HTMLButtonElement>('#actorSiteGroupSwitch [data-site-group="av-live"]');
    expect(liveButton?.classList.contains('actor-site-group-btn-active')).toBe(true);
    expect(liveButton?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('#actorSiteGroupSwitch [data-site-group="jp-av"]')?.getAttribute('aria-pressed')).toBe('false');
  });
});
