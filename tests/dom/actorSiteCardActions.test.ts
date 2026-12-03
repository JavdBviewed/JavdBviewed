/**
 * @file actorSiteCardActions.test.ts
 * @description 站点演员卡片：编辑/同步/删除对所有站点一致；接不上流程的同步置灰；"看资料"那张卡已撤
 * @module tests/dom
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActorRecord } from '../../apps/extension/src/types';
import { buildActorCardHtml } from '../../apps/extension/src/dashboard/tabs/actors/cardViewModel';
import {
  setupActorCardRuntime,
  type ActorCardRuntimeHandlers,
} from '../../apps/extension/src/dashboard/tabs/actors/actorCardRuntime';
import { renderActorListRuntime } from '../../apps/extension/src/dashboard/tabs/actors/actorListRuntime';
import {
  renderActorSiteGroupSwitch,
  setupActorControlsRuntime,
} from '../../apps/extension/src/dashboard/tabs/actors/actorControlsRuntime';
import { buildActorEditModalHtml } from '../../apps/extension/src/dashboard/tabs/actors/editModalModel';
import * as siteIdentityView from '../../apps/extension/src/dashboard/tabs/actors/actorSiteIdentityView';

const ACTORS_PARTIAL_PATH = 'apps/extension/src/dashboard/partials/tabs/actors.html';

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8');
}

function siteActor(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'stripchat-123',
    name: 'newbie',
    source: 'stripchat',
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://zh.stripchat.com/newbie',
    createdAt: 1,
    updatedAt: 1,
    identities: [{
      siteId: 'stripchat',
      current: 'newbie',
      former: ['oldbie'],
      currentUrl: 'https://zh.stripchat.com/newbie',
      confirmedAt: 1,
    }],
    ...over,
  };
}

function javdbActor(): ActorRecord {
  return {
    id: 'javdb-1',
    name: '有码女优',
    source: 'javdb',
    aliases: [],
    gender: 'female',
    category: 'censored',
    createdAt: 1,
    updatedAt: 1,
    details: { worksCount: 12 },
  };
}

function cardHandlers(overrides: Partial<ActorCardRuntimeHandlers> = {}): ActorCardRuntimeHandlers {
  return {
    copyActorName: vi.fn(),
    openActorWorks: vi.fn(),
    editActorSourceData: vi.fn(),
    refreshActorMetadata: vi.fn().mockResolvedValue({ success: true, changes: { nameChanged: false, avatarChanged: false, genderChanged: false, categoryChanged: false } }),
    deleteActor: vi.fn(),
    toggleBlacklisted: vi.fn().mockResolvedValue(undefined),
    toggleFavorited: vi.fn().mockResolvedValue(undefined),
    toggleAliasesExpansion: vi.fn(),
    checkAliasesOverflow: vi.fn(),
    addSubscription: vi.fn().mockResolvedValue(undefined),
    removeSubscription: vi.fn().mockResolvedValue(undefined),
    isSubscribedOnly: () => false,
    reloadActors: vi.fn().mockResolvedValue(undefined),
    showMessage: vi.fn(),
    logError: vi.fn(),
    ...overrides,
  };
}

/** 卡片底部操作行里三颗通用动作的文案与图标，按出现顺序取 */
function commonActions(card: Element): Array<{ title: string; icon: string }> {
  return Array.from(card.querySelectorAll('.actor-card-actions button'))
    .filter(button => button.matches('.actor-edit-btn, .actor-refresh-btn, .actor-delete-btn'))
    .map(button => ({
      title: button.getAttribute('title') ?? '',
      icon: button.querySelector('i')?.className ?? '',
    }));
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('编辑 / 同步 / 删除 是所有站点共有的动作', () => {
  it('站点卡片的三个动作与有影片的卡片同名同图标同顺位', () => {
    document.body.innerHTML = buildActorCardHtml(siteActor(), { viewMode: 'list' });
    const siteActions = commonActions(document.querySelector('.actor-card') as Element);

    document.body.innerHTML = buildActorCardHtml(javdbActor(), { viewMode: 'list' });
    const javdbActions = commonActions(document.querySelector('.actor-card') as Element);

    expect(siteActions.map(action => action.title)).toEqual(['编辑', '同步', '删除']);
    expect(siteActions.map(action => action.icon)).toEqual(javdbActions.map(action => action.icon));
    expect(siteActions.map(action => action.title)).toEqual(javdbActions.map(action => action.title));
  });

  it('卡片视图的站点卡片也带这三个动作', () => {
    document.body.innerHTML = buildActorCardHtml(siteActor(), { viewMode: 'card' });
    const titles = commonActions(document.querySelector('.actor-card') as Element).map(action => action.title);
    expect(titles).toEqual(['编辑', '同步', '删除']);
  });

  it('点编辑走演员编辑界面，点同步走刷新，点删除走删除', async () => {
    const actor = siteActor();
    document.body.innerHTML = buildActorCardHtml(actor, { viewMode: 'card' });
    const handlers = cardHandlers();
    setupActorCardRuntime(actor.id, handlers);

    document.querySelector<HTMLButtonElement>(`.actor-edit-btn[data-actor-id="${actor.id}"]`)?.click();
    document.querySelector<HTMLButtonElement>(`.actor-refresh-btn[data-actor-id="${actor.id}"]`)?.click();
    document.querySelector<HTMLButtonElement>(`.actor-delete-btn[data-actor-id="${actor.id}"]`)?.click();

    expect(handlers.editActorSourceData).toHaveBeenCalledWith(actor.id);
    expect(handlers.deleteActor).toHaveBeenCalledWith(actor.id);
    await vi.waitFor(() => {
      expect(handlers.refreshActorMetadata).toHaveBeenCalledWith(actor.id);
    });
  });

  it('站点记录点编辑打开的是演员编辑界面（能改姓名与别名）', () => {
    const html = buildActorEditModalHtml(siteActor());
    expect(html).toContain('id="edit-actor-name"');
    expect(html).toContain('id="edit-actor-aliases"');
    expect(html).toContain('value="newbie"');
  });
});

describe('接不上读取流程的站点：同步照实置灰', () => {
  it('按钮是禁用的，title 说清为什么', () => {
    document.body.innerHTML = buildActorCardHtml(siteActor({ source: 'chaturbate' }), { viewMode: 'list' });
    const syncButton = document.querySelector<HTMLButtonElement>('.actor-refresh-btn');
    expect(syncButton).not.toBeNull();
    expect(syncButton?.disabled).toBe(true);
    expect(syncButton?.getAttribute('title')).toBe('这一站还没接上单独的同步入口，暂时不能刷新');
  });

  it('禁用的按钮点了不会走到刷新流程', async () => {
    const actor = siteActor({ source: 'chaturbate' });
    document.body.innerHTML = buildActorCardHtml(actor, { viewMode: 'list' });
    const handlers = cardHandlers();
    setupActorCardRuntime(actor.id, handlers);

    document.querySelector<HTMLButtonElement>('.actor-refresh-btn')?.click();
    await Promise.resolve();
    expect(handlers.refreshActorMetadata).not.toHaveBeenCalled();
  });
});

describe('"看资料"那张卡已经撤掉', () => {
  it('卡片上没有开这张卡的入口，模型也不再导出打开它的方法', () => {
    document.body.innerHTML = buildActorCardHtml(siteActor(), { viewMode: 'card' });
    expect(document.querySelector('.actor-card')?.innerHTML).not.toContain('fa-id-card');
    expect(document.querySelector('.actor-card')?.innerHTML).not.toContain('看资料');
    expect('showActorSiteIdentityModal' in siteIdentityView).toBe(false);
  });

  it('卡片正文仍带着站点名与关注状态，信息没被掏空', () => {
    document.body.innerHTML = buildActorCardHtml(siteActor(), { viewMode: 'list' });
    const meta = document.querySelector('.actor-card-meta')?.textContent ?? '';
    expect(meta).toContain('StripChat');
    expect(meta).toContain('已关注');
  });

  it('改过名字之后，卡片上还看得到平台上的 ID', () => {
    document.body.innerHTML = buildActorCardHtml(siteActor({ name: '大家叫的名字' }), { viewMode: 'list' });
    const cardText = document.querySelector('.actor-card')?.textContent ?? '';
    expect(cardText).toContain('大家叫的名字');
    expect(cardText).toContain('平台 ID newbie');
  });
});

describe('类别切换控件', () => {
  it('页面骨架里是两段式切换，不再是按站点的下拉', () => {
    const partial = readRepoFile(ACTORS_PARTIAL_PATH);
    expect(partial).toContain('id="actorSiteGroupSwitch"');
    expect(partial).not.toContain('id="actorSiteFilter"');
  });

  it('默认选中 JP-AV，点 AV-LIVE 就把筛选切过去', () => {
    document.body.innerHTML = readRepoFile(ACTORS_PARTIAL_PATH);
    const changeSiteFilter = vi.fn();
    setupActorControlsRuntime({ subscribedOnly: false, blacklistFilter: 'all' }, {
      changeQuery: vi.fn(),
      changeSort: vi.fn(),
      changeGenderFilter: vi.fn(),
      changeCategoryFilter: vi.fn(),
      changeStatusFilter: vi.fn(),
      changeBlacklistFilter: vi.fn(),
      changeSiteFilter,
      changeSubscribedOnly: vi.fn(),
      changePageSize: vi.fn(),
      refreshActors: vi.fn(),
      toggleViewMode: vi.fn(),
      handleSelectAll: vi.fn(),
      handleBatchRefresh: vi.fn(),
      handleBatchBlacklist: vi.fn(),
      handleBatchSubscribe: vi.fn(),
      handleBatchDelete: vi.fn(),
      clearSelection: vi.fn(),
    });

    const jpAv = document.querySelector<HTMLButtonElement>('[data-site-group="jp-av"]');
    const avLive = document.querySelector<HTMLButtonElement>('[data-site-group="av-live"]');
    expect(jpAv?.getAttribute('aria-pressed')).toBe('true');
    expect(avLive?.getAttribute('aria-pressed')).toBe('false');
    expect(jpAv?.textContent).toBe('JP-AV');
    expect(avLive?.textContent).toBe('AV-LIVE');
    // 与操作区的按钮同一套底座
    expect(jpAv?.classList.contains('batch-btn')).toBe(true);

    avLive?.click();
    expect(changeSiteFilter).toHaveBeenCalledWith('av-live');
  });

  it('切换控件重画后选中态跟着变', () => {
    document.body.innerHTML = '<div id="actorSiteGroupSwitch"></div>';
    renderActorSiteGroupSwitch('jp-av');
    expect(document.querySelector('[data-site-group="jp-av"]')?.className).toContain('actor-site-group-btn-active');
    renderActorSiteGroupSwitch('av-live');
    expect(document.querySelector('[data-site-group="av-live"]')?.className).toContain('actor-site-group-btn-active');
    expect(document.querySelector('[data-site-group="jp-av"]')?.className).not.toContain('actor-site-group-btn-active');
  });
});

describe('AV-LIVE 的空列表说法', () => {
  it('说"还没有添加 AV-LIVE 的演员"，不出现站点名，也不提示去同步 JavDB', () => {
    Object.defineProperty(window, 'IntersectionObserver', {
      configurable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });

    const container = document.createElement('div');
    renderActorListRuntime(container, { actors: [], total: 0, page: 1, pageSize: 20, hasMore: false }, {
      currentQuery: '',
      currentViewMode: 'list',
      selectedActorIds: new Set(),
      subscribedActorIds: new Set(),
      showBlacklistBadge: false,
      siteFilter: 'av-live',
      openActorWorks: vi.fn(),
      selectActor: vi.fn(),
      setupActorCard: vi.fn(),
      updateBatchUi: vi.fn(),
    });

    expect(container.querySelector('.no-actors-text')?.textContent?.trim()).toBe('还没有添加 AV-LIVE 的演员');
    expect(container.textContent).not.toContain('StripChat');
    expect(container.textContent).not.toContain('JavDB');

    Reflect.deleteProperty(window, 'IntersectionObserver');
  });
});
