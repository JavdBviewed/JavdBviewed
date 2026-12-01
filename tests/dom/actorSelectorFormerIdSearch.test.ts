/**
 * @file actorSelectorFormerIdSearch.test.ts
 * @description 演员选择器（下拉搜索）也要能靠曾用 ID 搜到，并且显示当前名字
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActorSelector } from '../../apps/extension/src/dashboard/components/actorSelector';
import { actorManager } from '../../apps/extension/src/features/actors';
import type { ActorRecord } from '../../apps/extension/src/types';

vi.mock('../../apps/extension/src/features/actors', () => ({
  actorManager: { getAllActors: vi.fn() },
}));

vi.mock('../../apps/extension/src/dashboard/ui/toast', () => ({
  showMessage: vi.fn(),
}));

function javdbActor(): ActorRecord {
  return {
    id: 'actor-1',
    name: '有码女优',
    aliases: ['别名甲'],
    gender: 'female',
    category: 'censored',
    profileUrl: 'https://javdb.com/actors/actor-1',
    createdAt: 1,
    updatedAt: 1,
  };
}

function renamedStreamer(): ActorRecord {
  return {
    id: 'live-1',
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
      confirmedAt: 1_760_000_000_000,
    }],
  };
}

function filterBy(selector: ActorSelector, query: string): ActorRecord[] {
  const searchInput = selector['modal']?.querySelector('#actorSelectorSearch') as HTMLInputElement | null;
  if (searchInput) searchInput.value = query;
  return selector['getFilteredActors']();
}

afterEach(() => {
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('演员选择器的搜索口径', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(actorManager.getAllActors).mockResolvedValue([javdbActor(), renamedStreamer()]);
  });

  it('用曾用 ID 搜：找得到这个人', async () => {
    const selector = new ActorSelector();
    await selector.showSelector([], () => {});

    expect(filterBy(selector, 'oldbie').map(actor => actor.id)).toEqual(['live-1']);
  });

  it('用当前 ID 搜也找得到，两条入口同口径', async () => {
    const selector = new ActorSelector();
    await selector.showSelector([], () => {});

    expect(filterBy(selector, 'newbie').map(actor => actor.id)).toEqual(['live-1']);
    expect(filterBy(selector, 'OLD').map(actor => actor.id)).toEqual(['live-1']);
  });

  it('JavDB 演员仍只按展示名与别名命中', async () => {
    const selector = new ActorSelector();
    await selector.showSelector([], () => {});

    expect(filterBy(selector, '别名甲').map(actor => actor.id)).toEqual(['actor-1']);
    expect(filterBy(selector, '有码')).toEqual([expect.objectContaining({ id: 'actor-1' })]);
    expect(filterBy(selector, 'oldbie')).toEqual([expect.objectContaining({ id: 'live-1' })]);
  });

  it('渲染出来的行显示的是当前名字，不是被搜的旧名字', async () => {
    const selector = new ActorSelector();
    await selector.showSelector([], () => {});
    const listContainer = selector['modal']?.querySelector('#actorSelectorList') as HTMLElement;
    const searchInput = selector['modal']?.querySelector('#actorSelectorSearch') as HTMLInputElement;
    searchInput.value = 'oldbie';
    selector['refreshFilteredList']();

    expect(listContainer.textContent).toContain('newbie');
    expect(listContainer.textContent).not.toContain('oldbie');
  });
});
