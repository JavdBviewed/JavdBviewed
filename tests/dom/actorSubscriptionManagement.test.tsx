/**
 * @file actorSubscriptionManagement.test.tsx
 * @description 演员库页上的「演员订阅管理」：装进真的演员库页面骨架后确实出现，
 *              暂停／恢复／取消／停止／改频率点的仍是原来那几条消息
 * @module tests/dom
 *
 * 立约原因（12-06）：后台只要有一条在跑的订阅计划就会建一条每 1 分钟一次的闹钟，
 * 而改频率／暂停／停止原先只在已撤下入口的「来源资料」页 —— 等于界面外的活动没地方关。
 * 管理控件搬到演员库页之后，这个落点必须有人钉住：
 * 本用例把 apps/extension/src/dashboard/partials/tabs/actors.html 的真实骨架装进文档，
 * 再走挂载函数，断言这块真的出现在页面上，并且每条操作发的消息与搬到之前一字不差
 * （协议白名单见 shared/protocols/sourceSubscription.ts；11-21 那次整份展开多带键，
 *  点了就失败，判据在 tests/dom/sourceSubscriptionSetPayloadLock.test.ts）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import {
  ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID,
  hideActorSubscriptionManager,
  mountActorSubscriptionManager,
  unmountActorSubscriptionManager,
} from '../../apps/extension/src/apps/dashboard/components/mountActorSubscriptionManager';

const send = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: send }));

const ACTORS_PARTIAL_PATH = 'apps/extension/src/dashboard/partials/tabs/actors.html';
const item = {
  key: JSON.stringify(['site', 1, 'javbus', 'actor', 'a']),
  ref: { siteId: 'javbus', kind: 'actor', externalId: 'a' },
  name: 'Synthetic actor',
  url: 'https://javbus.test/star/a',
  enabled: true,
  revision: 1,
};
/** 让微任务与 React 调度落定；端口回调严格排在已入队任务之后。 */
async function flush(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 10; round++) await Promise.resolve();
  });
}
function paint(action: () => void): void {
  act(action);
}
function click(text: string): void {
  const button = Array.from(document.querySelectorAll('button')).find(node => node.textContent === text) as HTMLButtonElement | undefined;
  if (!button) throw new Error(`演员库页上找不到按钮：${text}`);
  act(() => {
    button.click();
  });
}
function sent(type: string): Record<string, unknown>[] {
  return send.mock.calls.map(([request]) => request as Record<string, unknown>).filter(request => request.type === type);
}
const panel = () => document.querySelector(`#${ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID} [data-source-subscriptions="subscriptions"]`);

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  send.mockReset();
  send.mockImplementation(async (request: { type: string }) => {
    if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime: { version: 1, revision: 0, entries: [] } };
    if (request.type === 'SOURCE_SUBSCRIPTION:GET') return { success: true, subscription: item };
    if (request.type === 'SOURCE_SUBSCRIPTION:STOP') return { success: true, notice: '已停止检查，当前进度保留' };
    return { success: true, subscriptions: [item] };
  });
  // 用演员库页的真实骨架，而不是临时造的容器：节点没在页面上就该红。
  document.body.innerHTML = readFileSync(path.resolve(process.cwd(), ACTORS_PARTIAL_PATH), 'utf8');
});
afterEach(() => {
  act(unmountActorSubscriptionManager);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('演员库页上的演员订阅管理', () => {
  it('这块真的渲染在演员库页上，并列出在跑的订阅', async () => {
    paint(mountActorSubscriptionManager);
    await flush();
    expect(panel(), '演员库页上没有出现演员订阅管理').not.toBeNull();
    expect(panel()?.textContent).toContain('Synthetic actor');
    expect(panel()?.textContent).toContain('JavBus');
    expect(panel()?.textContent).toContain('已订阅');
  });

  it('暂停与取消走的是原来的 SET，载荷仍是协议那六个字段', async () => {
    paint(mountActorSubscriptionManager);
    await flush();
    click('暂停订阅');
    await flush();
    expect(sent('SOURCE_SUBSCRIPTION:SET')).toEqual([
      { type: 'SOURCE_SUBSCRIPTION:SET', ref: item.ref, name: item.name, url: item.url, enabled: false, removed: false, expectedRevision: 1 },
    ]);
    click('取消订阅');
    await flush();
    expect(sent('SOURCE_SUBSCRIPTION:SET')[1]).toMatchObject({ enabled: false, removed: true, expectedRevision: 1 });
  });

  it('改频率与立即检查走的是原来的 SCHEDULE 与 SCAN', async () => {
    let runtime = { version: 1, revision: 0, entries: [] };
    send.mockImplementation(async (request: { type: string; intervalMinutes?: number }) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime };
      if (request.type === 'SOURCE_SUBSCRIPTION:SCHEDULE') {
        runtime = { version: 1, revision: 1, entries: [{ ref: item.ref, intervalMinutes: request.intervalMinutes ?? 0, revision: 1, subscriptionRevision: 1, nextCheckAt: Date.now() + 3_600_000 }] };
        return { success: true, runtime, notice: '已开启本机自动检查' };
      }
      if (request.type === 'SOURCE_SUBSCRIPTION:SCAN') return { success: true, notice: '本次检查完成' };
      return { success: true, subscriptions: [item] };
    });
    paint(mountActorSubscriptionManager);
    await flush();
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Synthetic actor 自动检查"]');
    expect(select, '演员库页上没有检查频率选择').not.toBeNull();
    expect(select?.value).toBe('0');
    await act(async () => {
      select!.value = '360';
      select!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(sent('SOURCE_SUBSCRIPTION:SCHEDULE')[0]).toMatchObject({ ref: item.ref, expectedRevision: 1, intervalMinutes: 360 });
    click('检查作品');
    await flush();
    expect(sent('SOURCE_SUBSCRIPTION:SCAN')[0]).toEqual({ type: 'SOURCE_SUBSCRIPTION:SCAN', ref: item.ref, expectedRevision: 1, restart: false });
    expect(panel()?.textContent).toContain('下次约');
  });

  it('后台正在自动检查时，这块能停掉它：先读当前版本再发 STOP', async () => {
    send.mockImplementation(async (request: { type: string }) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') {
        return { success: true, runtime: { version: 1, revision: 1, entries: [{ ref: item.ref, intervalMinutes: 60, revision: 1, subscriptionRevision: 1, nextCheckAt: Date.now() }], active: { ref: item.ref, name: item.name, automatic: true, startedAt: 1000, updatedAt: 2000, pages: 3 } } };
      }
      if (request.type === 'SOURCE_SUBSCRIPTION:GET') return { success: true, subscription: { ...item, revision: 7 } };
      if (request.type === 'SOURCE_SUBSCRIPTION:STOP') return { success: true, notice: '已停止检查，当前进度保留' };
      return { success: true, subscriptions: [item] };
    });
    paint(mountActorSubscriptionManager);
    await flush();
    expect(panel()?.textContent).toContain('自动检查中');
    expect(panel()?.textContent).toContain('已处理 3 页');
    click('停止本次检查');
    await flush();
    expect(sent('SOURCE_SUBSCRIPTION:STOP')[0]).toEqual({ type: 'SOURCE_SUBSCRIPTION:STOP', ref: item.ref, expectedRevision: 7 });
  });

  it('切走演员库就停掉这块的轮询，回来重新读到最新进度', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    let pages = 1;
    send.mockImplementation(async (request: { type: string }) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') {
        return { success: true, runtime: { version: 1, revision: 0, entries: [], active: { ref: item.ref, name: item.name, automatic: true, startedAt: 1000, updatedAt: 2000, pages } } };
      }
      return { success: true, subscriptions: [item] };
    });
    paint(mountActorSubscriptionManager);
    await flush();
    const reads = () => send.mock.calls.filter(([request]) => (request as { type: string }).type === 'SOURCE_SUBSCRIPTION:RUNTIME').length;
    const first = reads();
    expect(first).toBeGreaterThan(0);
    paint(hideActorSubscriptionManager);
    await flush();
    const stoppedAt = reads();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(reads()).toBe(stoppedAt);
    pages = 4;
    paint(mountActorSubscriptionManager);
    await flush();
    expect(reads()).toBeGreaterThan(stoppedAt);
    expect(panel()?.textContent).toContain('已处理 4 页');
  });
});
