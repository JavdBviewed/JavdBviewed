/**
 * @file newWorksSiteDiscoveryBoard.test.tsx
 * @description 新作品页上的「新站发现」：装进真的新作品页面骨架后确实出现，
 *              筛选、标已读与恢复显示点的仍是原来那几条消息
 * @module tests/dom
 *
 * 立约原因（12-06）：这段合并卡原先只在已撤下入口的「来源资料」页——用户每天检订阅
 * 攒下的新发现、以及"读过没有、要不要在本机列表里显示"的选择，都没地方点。
 * 搬到新作品页之后，这个落点必须有人钉住：本用例把
 * apps/extension/src/dashboard/partials/tabs/new-works.html 的真实骨架装进文档，
 * 再走挂载函数，断言这块真的出现在页面上，并且每条操作发的消息与搬到之前一字不差
 * （协议白名单见 shared/protocols/sourceDiscoveryGroup.ts）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement } from 'react';
import {
  SOURCE_DISCOVERY_BOARD_MOUNT_ID,
  hideSourceDiscoveryBoard,
  mountSourceDiscoveryBoard,
  unmountSourceDiscoveryBoard,
} from '../../apps/extension/src/apps/dashboard/components/mountSourceDiscoveryBoard';

const send = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: send }));

const NEW_WORKS_PARTIAL_PATH = 'apps/extension/src/dashboard/partials/tabs/new-works.html';
const firstKey = JSON.stringify(['site', 1, 'javbus', 'movie', 'SYN-001']);
const secondKey = JSON.stringify(['site', 1, 'missav', 'movie', 'SYN-001']);
const members = [{ key: firstKey, bindingRevision: 1, stateRevision: 2 }, { key: secondKey, bindingRevision: 1, stateRevision: 1 }];
const group = {
  key: firstKey, basis: 'explicit-legacy', members, isRead: false, isHidden: false,
  conflicts: { isRead: true, isHidden: true },
  works: ['javbus', 'missav'].map((siteId, i) => ({
    key: members[i].key,
    movie: { ref: { siteId, kind: 'movie', externalId: 'SYN-001' }, sourceUrl: `https://${siteId}.test/SYN-001`, fields: { title: { value: 'Synthetic shared discovery' }, code: { value: 'SYN-001' } } },
    sources: [{ name: `Actor ${i}` }],
  })),
};
/** 让微任务与 React 调度落定；端口回调严格排在已入队任务之后。 */
async function flush(): Promise<void> {
  await act(async () => { for (let round = 0; round < 10; round++) await Promise.resolve(); });
}
function paint(action: () => void): void { act(action); }
function click(text: string): void {
  const button = Array.from(document.querySelectorAll('button')).find(node => node.textContent === text) as HTMLButtonElement | undefined;
  if (!button) throw new Error(`新作品页上找不到按钮：${text}`);
  act(() => { button.click(); });
}
function sent(type: string): Record<string, unknown>[] {
  return send.mock.calls.map(([request]) => request as Record<string, unknown>).filter(request => request.type === type);
}
const board = () => document.querySelector(`#${SOURCE_DISCOVERY_BOARD_MOUNT_ID} [data-source-subscriptions="discoveries"]`);

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  send.mockReset();
  send.mockImplementation(async (request: { type: string }) => {
    if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime: { version: 1, revision: 0, entries: [] } };
    if (request.type === 'SOURCE_SUBSCRIPTION:GROUP_STATE') return { success: true, notice: '已保存' };
    return { success: true, groups: [group] };
  });
  // 用新作品页的真实骨架，而不是临时造的容器：节点没在页面上就该红。
  document.body.innerHTML = readFileSync(path.resolve(process.cwd(), NEW_WORKS_PARTIAL_PATH), 'utf8');
});
afterEach(() => {
  act(unmountSourceDiscoveryBoard);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('新作品页上的新站发现', () => {
  it('这块真的渲染在新作品页上，并把每个站点与演员来源都列出来', async () => {
    paint(mountSourceDiscoveryBoard);
    await flush();
    expect(board(), '新作品页上没有出现新站发现').not.toBeNull();
    expect(board()?.textContent).toContain('新发现');
    expect(board()?.querySelectorAll('article')).toHaveLength(1);
    expect(board()?.textContent).toContain('Actor 0');
    expect(board()?.textContent).toContain('Actor 1');
    expect(board()?.textContent).toContain('已读状态不一致');
    expect(board()?.textContent).toContain('隐藏状态不一致');
  });

  it('默认读未读，切到已隐藏走的是原来那一条 GROUPS 筛选', async () => {
    paint(mountSourceDiscoveryBoard);
    await flush();
    expect(sent('SOURCE_SUBSCRIPTION:GROUPS')[0]).toEqual({ type: 'SOURCE_SUBSCRIPTION:GROUPS', filter: 'unread' });
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="发现筛选"]');
    expect(select, '新作品页上没有发现筛选').not.toBeNull();
    await act(async () => {
      select!.value = 'hidden';
      select!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(sent('SOURCE_SUBSCRIPTION:GROUPS').at(-1)).toEqual({ type: 'SOURCE_SUBSCRIPTION:GROUPS', filter: 'hidden' });
  });

  it('整组标已读发的仍是原来那五个字段，不借机改成逐条写', async () => {
    paint(mountSourceDiscoveryBoard);
    await flush();
    click('整组标为已读');
    await flush();
    expect(sent('SOURCE_SUBSCRIPTION:GROUP_STATE')).toEqual([
      { type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key: firstKey, field: 'isRead', value: true, expectedMembers: members },
    ]);
    expect(sent('SOURCE_SUBSCRIPTION:STATE')).toHaveLength(0);
    expect(board()?.textContent).toContain('已保存');
  });

  it('切走新作品就停掉这块的读取，回来重新读到最新发现', async () => {
    paint(mountSourceDiscoveryBoard);
    await flush();
    const reads = () => send.mock.calls.filter(([request]) => (request as { type: string }).type === 'SOURCE_SUBSCRIPTION:GROUPS').length;
    expect(reads()).toBeGreaterThan(0);
    const stoppedAt = reads();
    paint(hideSourceDiscoveryBoard);
    await flush();
    expect(board(), '切走新作品后这块不该还挂在页面上').toBeNull();
    send.mockImplementation(async (request: { type: string }) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime: { version: 1, revision: 0, entries: [] } };
      return { success: true, groups: [{ ...group, isRead: true, conflicts: { isRead: false, isHidden: false } }] };
    });
    paint(mountSourceDiscoveryBoard);
    await flush();
    expect(send.mock.calls.filter(([request]) => (request as { type: string }).type === 'SOURCE_SUBSCRIPTION:GROUPS').length).toBeGreaterThan(stoppedAt);
    expect(board()?.textContent).toContain('已读');
  });
});
