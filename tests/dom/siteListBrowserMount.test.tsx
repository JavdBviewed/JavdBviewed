/**
 * @file siteListBrowserMount.test.tsx
 * @description 收藏中心「按站点」这块：装进真的收藏中心页面骨架后确实出现，
 *              挑清单、按站点看、逐条撤出走的仍是原来那几条消息
 * @module tests/dom
 *
 * 立约原因（12-06）：这段混看原先只在已撤下入口的「来源资料」页，收藏中心只有清单名字，
 * 看不出某一份清单装着哪几站的片。搬到收藏中心后，这个落点必须有人钉住：
 * 本用例把 apps/extension/src/dashboard/partials/tabs/lists.html 的真实骨架装进文档，
 * 再走挂载函数，断言这块真的出现在「按站点」那一类里，并且每条操作发的消息与搬到之前一字不差。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import {
  SITE_LIST_BROWSER_MOUNT_ID,
  hideSiteListBrowser,
  mountSiteListBrowser,
  unmountSiteListBrowser,
} from '../../apps/extension/src/apps/dashboard/components/mountSiteListBrowser';

const send = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: send }));
vi.mock('../../apps/extension/src/features/workMetadata/localMovieClient', () => ({ requestLocalMovie: send }));

const LISTS_PARTIAL_PATH = 'apps/extension/src/dashboard/partials/tabs/lists.html';
const page = {
  list: { id: 'local-test', name: 'Synthetic list' },
  items: [
    { key: 'old', kind: 'legacy', id: 'old', title: 'Old synthetic movie', status: 'viewed' },
    { key: 'bus', kind: 'source', ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, bindingRevision: 0, title: 'New synthetic movie', status: 'want' },
  ],
  nextCursor: null,
};
async function flush(): Promise<void> {
  await act(async () => { for (let round = 0; round < 10; round++) await Promise.resolve(); });
}
function sent(type: string): Record<string, unknown>[] {
  return send.mock.calls.map(([request]) => request as Record<string, unknown>).filter(request => request.type === type);
}
const panel = () => document.querySelector(`#${SITE_LIST_BROWSER_MOUNT_ID} [data-source-lists]`);

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  window.location.hash = '#tab-lists/sites/local-test';
  send.mockReset();
  send.mockImplementation(async (request: { type: string }) => {
    if (request.type === 'SITE_LIST:OPTIONS') return { success: true, lists: [{ id: 'local-test', name: 'Synthetic list' }] };
    if (request.type === 'SITE_LIST:QUERY') return { success: true, page };
    if (request.type === 'SITE_LIST:REMOVE_LEGACY') return { success: true };
    return { success: true, movie: { listIds: [] } };
  });
  // 用收藏中心的真实骨架，而不是临时造的容器：节点没在页面上就该红。
  document.body.innerHTML = readFileSync(path.resolve(process.cwd(), LISTS_PARTIAL_PATH), 'utf8');
});
afterEach(() => {
  act(unmountSiteListBrowser);
  document.body.replaceChildren();
  window.location.hash = '';
  vi.restoreAllMocks();
});

describe('收藏中心里的「按站点」', () => {
  it('这块真的渲染在收藏中心的节点里，并按站点摆开清单成员', async () => {
    act(mountSiteListBrowser);
    await flush();
    expect(panel(), '收藏中心里没有出现在这一站清单里有哪些片那块').not.toBeNull();
    expect(panel()?.textContent).toContain('Synthetic list');
    expect(panel()?.textContent).toContain('Old synthetic movie');
    expect(panel()?.textContent).toContain('New synthetic movie');
    expect(panel()?.querySelectorAll('[data-site-group]')).toHaveLength(2);
    expect(panel()?.textContent).toContain('JavBus · 1 部');
  });

  it('地址里带的那份清单会被选上，读的仍是原来那两条消息', async () => {
    act(mountSiteListBrowser);
    await flush();
    expect(sent('SITE_LIST:OPTIONS')).toEqual([{ type: 'SITE_LIST:OPTIONS' }]);
    expect(sent('SITE_LIST:QUERY')[0]).toEqual({ type: 'SITE_LIST:QUERY', listId: 'local-test', limit: 25 });
    expect(new Set(send.mock.calls.map(([request]) => (request as { type: string }).type)))
      .toEqual(new Set(['SITE_LIST:OPTIONS', 'SITE_LIST:QUERY']));
  });

  it('撤出番号库那一条走的仍是原来的 REMOVE_LEGACY', async () => {
    act(mountSiteListBrowser);
    await flush();
    const remove = panel()?.querySelector('button[aria-label="移出清单 old"]') as HTMLButtonElement | undefined;
    expect(remove, '找不到撤出按钮').toBeTruthy();
    await act(async () => remove?.click());
    await flush();
    expect(sent('SITE_LIST:REMOVE_LEGACY')).toEqual([{ type: 'SITE_LIST:REMOVE_LEGACY', listId: 'local-test', videoId: 'old' }]);
  });

  it('切走收藏中心就收掉这块，回来按地址重新读到那一份清单', async () => {
    act(mountSiteListBrowser);
    await flush();
    expect(panel()).not.toBeNull();
    act(hideSiteListBrowser);
    await flush();
    expect(panel(), '切走后这块不该还留在页面上').toBeNull();
    act(mountSiteListBrowser);
    await flush();
    expect(panel(), '回到收藏中心后这块要重新出现').not.toBeNull();
  });
});
