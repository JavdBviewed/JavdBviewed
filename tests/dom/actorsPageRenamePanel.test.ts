/**
 * @file actorsPageRenamePanel.test.ts
 * @description 演员库页面不再出现"待确认改名"那一栏（容器、条数、按钮、说明文案一个不留），
 *              同时钉住手工录入和编辑演员这条路仍然完整可用
 * @module tests/dom
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActorRecord } from '../../apps/extension/src/types';
import { buildActorCardHtml } from '../../apps/extension/src/dashboard/tabs/actors/cardViewModel';
import {
  setupActorCardRuntime,
  type ActorCardRuntimeHandlers,
} from '../../apps/extension/src/dashboard/tabs/actors/actorCardRuntime';
import { showActorEditModalRuntime } from '../../apps/extension/src/dashboard/tabs/actors/actorEditModalRuntime';

const ACTORS_PARTIAL_PATH = 'apps/extension/src/dashboard/partials/tabs/actors.html';
const ACTORS_TAB_PATH = 'apps/extension/src/dashboard/tabs/actors.ts';

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8');
}

/** 把演员库页面的真实骨架装进文档，再按页面里有什么来判定 */
function mountActorsPage(): void {
  document.body.innerHTML = readRepoFile(ACTORS_PARTIAL_PATH);
}

function javdbActor(overrides: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'actor-1',
    name: 'Alice',
    aliases: ['A1'],
    gender: 'female',
    category: 'censored',
    avatarUrl: 'https://example.com/a.jpg',
    profileUrl: 'https://javdb.com/actors/actor-1',
    createdAt: 1,
    updatedAt: 10,
    manuallyEditedFields: [],
    ...overrides,
  };
}

function cardHandlers(overrides: Partial<ActorCardRuntimeHandlers> = {}): ActorCardRuntimeHandlers {
  return {
    copyActorName: vi.fn(),
    openActorWorks: vi.fn(),
    editActorSourceData: vi.fn(),
    refreshActorMetadata: vi.fn().mockResolvedValue({ status: 'skipped' }),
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

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('演员库页面不再出现"待确认改名"那一栏', () => {
  it('页面骨架里没有放这栏的容器', () => {
    mountActorsPage();

    expect(document.getElementById('actorRenameReviewContainer')).toBeNull();
    expect(document.querySelector('.rename-review-wrapper')).toBeNull();
    expect(document.querySelector('.rename-review-panel')).toBeNull();
    expect(document.querySelector('.rename-review-list')).toBeNull();
  });

  it('这栏的标题、条数、说明文字在页面上一个字都不出现', () => {
    mountActorsPage();
    const pageText = document.body.textContent ?? '';

    expect(pageText).not.toContain('改名');
    expect(pageText).not.toMatch(/待确认/);
    expect(pageText).not.toMatch(/（\s*\d+\s* 条）/);
    expect(readRepoFile(ACTORS_PARTIAL_PATH)).not.toContain('有待确认的改名');
  });

  it('演员库标签页的代码也不再往页面上挂这栏', () => {
    const tabSource = readRepoFile(ACTORS_TAB_PATH);

    expect(tabSource).not.toContain('actorRenameReviewContainer');
    expect(tabSource).not.toMatch(/renderRenameReviews|refreshPendingRenames|setPendingRenames/);
    expect(tabSource).not.toMatch(/buildRenameReviewHtml|buildRenameReviewRows|setupRenameReviewRuntime/);
    expect(tabSource).not.toMatch(/renameReviewView|renameReviewRuntime/);
    // 页面上不再持有这份数据：留着一个永远读空的列表，就等于留一个永远是 0 的计数
    expect(tabSource).not.toMatch(/pendingRenames|PendingRenameReview/);
    expect(tabSource).not.toMatch(/loadPendingRenames|addPendingRenames|removePendingRenames/);
  });
});

describe('不许留下空转的按钮和计数', () => {
  it('页面上没有改名候选按钮、"先不改"按钮，也没有留着不动的数字', () => {
    mountActorsPage();
    const buttons = Array.from(document.querySelectorAll('button'));
    const buttonSummary = buttons
      .map(button => `${button.className}|${button.id}|${(button.textContent ?? '').trim()}`)
      .join('\n');

    expect(document.querySelector('.rename-review-accept')).toBeNull();
    expect(document.querySelector('.rename-review-dismiss')).toBeNull();
    expect(buttonSummary).not.toMatch(/rename-review/);
    expect(buttonSummary).not.toMatch(/先不改|就是 /);
    expect(document.querySelector('[data-rename-count]')).toBeNull();
    expect(document.querySelector('.rename-review-count')).toBeNull();
  });

  it('页面上的既有控件（搜索、筛选、批量、列表、分页）一个都没被顺手带走', () => {
    mountActorsPage();
    const mustKeep = [
      'actorSearchInput',
      'actorGenderFilter',
      'actorCategoryFilter',
      'actorStatusFilter',
      'actorSiteGroupSwitch',
      'actorSortSelect',
      'toggleActorViewModeBtn',
      'actorPageSizeSelect',
      'actorBatchOperations',
      'actorBatchRefreshBtn',
      'actorBatchBlacklistBtn',
      'actorBatchSubscribeBtn',
      'actorBatchDeleteBtn',
      'actorCancelBatchBtn',
      'actorListLoading',
      'actorListContainer',
      'actorPaginationContainer',
      'actorStatsContainer',
    ];

    for (const id of mustKeep) {
      expect(document.getElementById(id), `缺少控件 ${id}`).not.toBeNull();
    }
  });
});

describe('手工录入和编辑演员这条路仍然完整', () => {
  it('卡片上的编辑入口还在，点一次就走到编辑流程', () => {
    const actor = javdbActor();
    document.body.innerHTML = buildActorCardHtml(actor, { viewMode: 'list' });
    const handlers = cardHandlers();
    setupActorCardRuntime(actor.id, handlers, document);

    const editButton = document.querySelector<HTMLButtonElement>(`.actor-edit-btn[data-actor-id="${actor.id}"]`);
    expect(editButton).not.toBeNull();
    editButton?.click();

    expect(handlers.editActorSourceData).toHaveBeenCalledTimes(1);
    expect(vi.mocked(handlers.editActorSourceData).mock.calls[0]?.[0]).toBe(actor.id);
  });

  it('编辑框里改名字、加别名、换头像，保存能拿到改后的资料', async () => {
    const actor = javdbActor();
    const saveActor = vi.fn().mockResolvedValue(undefined);
    showActorEditModalRuntime(actor, { saveActor, showMessage: vi.fn(), logError: vi.fn() });

    const nameInput = document.querySelector<HTMLInputElement>('#edit-actor-name');
    const aliasesInput = document.querySelector<HTMLTextAreaElement>('#edit-actor-aliases');
    const avatarInput = document.querySelector<HTMLInputElement>('#edit-actor-avatar');
    expect(nameInput).not.toBeNull();
    expect(aliasesInput).not.toBeNull();
    expect(avatarInput).not.toBeNull();

    nameInput!.value = 'Alice New';
    nameInput!.dispatchEvent(new Event('change', { bubbles: true }));
    aliasesInput!.value = 'A1, 新别名';
    aliasesInput!.dispatchEvent(new Event('change', { bubbles: true }));
    avatarInput!.value = 'https://example.com/new.jpg';
    avatarInput!.dispatchEvent(new Event('change', { bubbles: true }));

    document.querySelector<HTMLButtonElement>('#save-actor')?.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(saveActor).toHaveBeenCalledTimes(1);
    const saved = saveActor.mock.calls[0]?.[0] as ActorRecord;
    expect(saved.name).toBe('Alice New');
    expect(saved.aliases).toEqual(['A1', '新别名']);
    expect(saved.avatarUrl).toBe('https://example.com/new.jpg');
    expect(saved.manuallyEditedFields).toEqual(expect.arrayContaining(['name', 'aliases', 'avatarUrl']));
  });

  it('站点来源的演员卡片也照样留着编辑入口', () => {
    const actor = javdbActor({ source: 'stripchat', profileUrl: 'https://zh.stripchat.com/alice' });
    document.body.innerHTML = buildActorCardHtml(actor, { viewMode: 'card' });
    const handlers = cardHandlers();
    setupActorCardRuntime(actor.id, handlers, document);

    expect(document.querySelector(`.actor-edit-btn[data-actor-id="${actor.id}"]`)).not.toBeNull();
    document.querySelector<HTMLButtonElement>(`.actor-edit-btn[data-actor-id="${actor.id}"]`)?.click();
    expect(handlers.editActorSourceData).toHaveBeenCalledTimes(1);
  });
});
