import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { SourceSubscriptions } from '../../apps/extension/src/apps/dashboard/pages/sources/SourceSubscriptions';
const send = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: send }));
let root: ReturnType<typeof createRoot>;let host: HTMLElement;
const item = { key: JSON.stringify(['site', 1, 'javbus', 'actor', 'a']), ref: { siteId: 'javbus', kind: 'actor', externalId: 'a' }, name: 'Synthetic actor', url: 'https://javbus.test/star/a', enabled: true, revision: 1 };
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); }); };
beforeEach(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;send.mockReset();host = document.createElement('div');document.body.append(host);root = createRoot(host); });
afterEach(() => { act(() => root.unmount());host.remove();vi.useRealTimers();vi.restoreAllMocks(); });
async function click(text: string) { await act(async () => { (Array.from(host.querySelectorAll('button')).find(button => button.textContent === text) as HTMLButtonElement).click(); });await flush(); }
describe('source subscription Dashboard feedback', () => {
  it('retains the error while refreshing a persisted partial checkpoint and clears the running notice', async () => {
    let failed = false;send.mockImplementation(async (request: any) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime: { version: 1, revision: 0, entries: [] } };
      if (request.type === 'SOURCE_SUBSCRIPTION:SCAN') { failed = true;return { success: false, error: '页面读取失败' }; }
      return { success: true, subscriptions: [failed ? { ...item, scan: { pages: 1, status: 'partial' } } : item] };
    });
    act(() => root.render(<SourceSubscriptions mode="subscriptions" refreshKey={0} />));await flush();await click('检查作品');
    expect(host.textContent).toContain('页面读取失败');expect(host.textContent).toContain('已检查 1 页');expect(host.textContent).toContain('继续检查');expect(host.textContent).not.toContain('正在检查演员页面');
  });
  it('allows a stop while a scan is pending and does not add a second scan request', async () => {
    let finish!: (value: unknown) => void;
    send.mockImplementation(async (request: any) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:SCAN') return new Promise(resolve => { finish = resolve; });
      if (request.type === 'SOURCE_SUBSCRIPTION:STOP') return { success: true, notice: '已停止' };
      if (request.type === 'SOURCE_SUBSCRIPTION:GET') return { success: true, subscription: item };
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime: { version: 1, revision: 0, entries: [] } };
      return { success: true, subscriptions: [item] };
    });
    act(() => root.render(<SourceSubscriptions mode="subscriptions" refreshKey={0} />));await flush();await click('检查作品');
    const scan = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '检查作品')!;expect(scan.disabled).toBe(true);
    await click('停止本次检查');expect(send.mock.calls.some(([request]) => request.type === 'SOURCE_SUBSCRIPTION:STOP')).toBe(true);
    await act(async () => finish({ success: false, error: '检查已停止' }));await flush();expect(host.textContent).not.toContain('停止本次检查');
  });
  it('defaults to manual and requires an explicit device schedule selection', async () => {
    let runtime: any = { version: 1, revision: 0, entries: [] };
    send.mockImplementation(async (request: any) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime };
      if (request.type === 'SOURCE_SUBSCRIPTION:SCHEDULE') { runtime = { version: 1, revision: 1, entries: [{ ref: item.ref, intervalMinutes: request.intervalMinutes, revision: 1, subscriptionRevision: 1, nextCheckAt: 1000 }] };return { success: true, runtime, notice: '已开启本机自动检查' }; }
      return { success: true, subscriptions: [item] };
    });
    act(() => root.render(<SourceSubscriptions mode="subscriptions" refreshKey={0} />));await flush();
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Synthetic actor 自动检查"]');
    expect(select).not.toBeNull();expect(select!.value).toBe('0');
    await act(async () => { select!.value = '360';select!.dispatchEvent(new Event('change', { bubbles: true })); });await flush();
    expect(send.mock.calls.find(([r]) => r.type === 'SOURCE_SUBSCRIPTION:SCHEDULE')?.[0]).toMatchObject({ ref: item.ref, expectedRevision: 1, intervalMinutes: 360 });
    expect(select!.value).toBe('360');expect(host.textContent).toContain('本机');
    expect(send.mock.calls.some(([r]) => r.type === 'SOURCE_SUBSCRIPTION:SCAN')).toBe(false);
  });
  it('shows a background run after reopening and reads its current revision before stopping', async () => {
    send.mockImplementation(async (request: any) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime: { version: 1, revision: 0, entries: [], active: { ref: item.ref, name: item.name, automatic: true, startedAt: 1000, updatedAt: 2000, pages: 3 } } };
      if (request.type === 'SOURCE_SUBSCRIPTION:GET') return { success: true, subscription: { ...item, revision: 7 } };
      if (request.type === 'SOURCE_SUBSCRIPTION:STOP') return { success: true, notice: '已停止' };
      return { success: true, subscriptions: [item] };
    });
    act(() => root.render(<SourceSubscriptions mode="subscriptions" refreshKey={0} />));await flush();
    expect(host.textContent).toContain('自动检查中');expect(host.textContent).toContain('已处理 3 页');
    await click('停止本次检查');expect(send.mock.calls.find(([r]) => r.type === 'SOURCE_SUBSCRIPTION:STOP')?.[0].expectedRevision).toBe(7);
    expect(send.mock.calls.some(([r]) => r.type === 'SOURCE_SUBSCRIPTION:SCAN')).toBe(false);
  });

  it('refreshes after a short background run completes between polls without starting work', async () => {
    vi.useFakeTimers();vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    let last: any;
    send.mockImplementation(async (request: any) => request.type === 'SOURCE_SUBSCRIPTION:RUNTIME' ? { success: true, runtime: { version: 1, revision: 0, entries: [], ...(last ? { last } : {}) } } : { success: true, subscriptions: [item] });
    act(() => root.render(<SourceSubscriptions mode="subscriptions" refreshKey={0} />));await flush();
    const reads = () => send.mock.calls.filter(([r]) => r.type === 'SOURCE_SUBSCRIPTION:LIST').length;
    expect(reads()).toBe(1);
    last = { ref: item.ref, name: item.name, automatic: true, startedAt: 1000, updatedAt: 2000, pages: 1, outcome: 'partial', message: '已保存进度' };
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });await flush();expect(reads()).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });expect(reads()).toBe(2);
    expect(send.mock.calls.some(([r]) => r.type === 'SOURCE_SUBSCRIPTION:SCAN')).toBe(false);
  });

});

describe('grouped source discoveries', () => {
  const firstKey = JSON.stringify(['site', 1, 'javbus', 'movie', 'SYN-001']);
  const secondKey = JSON.stringify(['site', 1, 'missav', 'movie', 'SYN-001']);
  const members = [{ key: firstKey, bindingRevision: 1, stateRevision: 2 }, { key: secondKey, bindingRevision: 1, stateRevision: 1 }];
  const group = {
    key: firstKey, basis: 'explicit-legacy', members, isRead: false, isHidden: false, conflicts: { isRead: true, isHidden: true },
    works: ['javbus', 'missav'].map((siteId, i) => ({ key: members[i].key, movie: { ref: { siteId, kind: 'movie', externalId: 'SYN-001' }, sourceUrl: `https://${siteId}.test/SYN-001`, fields: { title: { value: 'Synthetic shared discovery' }, code: { value: 'SYN-001' } } }, sources: [{ name: `Actor ${i}` }] })),
  };
  it('shows every source, exposes both conflict choices and sends the complete membership in one action', async () => {
    send.mockImplementation(async (request: any) => request.type === 'SOURCE_SUBSCRIPTION:RUNTIME' ? { success: true, runtime: { version: 1, revision: 0, entries: [] } } : request.type === 'SOURCE_SUBSCRIPTION:GROUP_STATE' ? { success: true } : { success: true, groups: [group] });
    act(() => root.render(<SourceSubscriptions mode="discoveries" refreshKey={0} />));await flush();
    expect(send.mock.calls.some(([r]) => r.type === 'SOURCE_SUBSCRIPTION:GROUPS')).toBe(true);
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(host.textContent).toContain('已读状态不一致');expect(host.textContent).toContain('隐藏状态不一致');
    expect(host.textContent).toContain('Actor 0');expect(host.textContent).toContain('Actor 1');
    expect(host.querySelectorAll('article a')).toHaveLength(2);
    await click('整组标为未读');
    expect(send.mock.calls.find(([r]) => r.type === 'SOURCE_SUBSCRIPTION:GROUP_STATE')?.[0]).toEqual({ type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key: firstKey, field: 'isRead', value: false, expectedMembers: members });
    expect(send.mock.calls.some(([r]) => r.type === 'SOURCE_SUBSCRIPTION:STATE')).toBe(false);
  });
  it('retains the group and explanation when a stale operation and follow-up read both fail', async () => {
    let failed = false;
    send.mockImplementation(async (request: any) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:RUNTIME') return { success: true, runtime: { version: 1, revision: 0, entries: [] } };
      if (request.type === 'SOURCE_SUBSCRIPTION:GROUP_STATE') { failed = true;return { success: false, error: '作品来源或状态已变化，请刷新后重新选择' }; }
      return failed ? { success: false, error: 'read' } : { success: true, groups: [group] };
    });
    act(() => root.render(<SourceSubscriptions mode="discoveries" refreshKey={0} />));await flush();await click('整组标为已读');
    expect(host.querySelectorAll('article')).toHaveLength(1);expect(host.textContent).toContain('作品来源或状态已变化');
  });
});

it('labels automatic discovery groups and sends the displayed identity token', async () => {
  const refs = ['A', 'B'].map(externalId => ({ siteId: 'javbus', kind: 'movie', externalId }));
  const works = refs.map((ref, index) => ({ key: JSON.stringify(['site', 1, ref.siteId, ref.kind, ref.externalId]), movie: { ref, sourceUrl: `https://www.javbus.com/${ref.externalId}`, fields: { title: { value: 'Synthetic group' } } }, sources: [{ name: `Actor ${index}` }] }));
  const group = { key: works[0].key, basis: 'proven-identity', token: 'a'.repeat(64), works, members: works.map(work => ({ key: work.key, bindingRevision: 0, stateRevision: 0 })), isRead: false, isHidden: false, conflicts: { isRead: false, isHidden: false } };
  send.mockImplementation(async request => request.type === 'SOURCE_SUBSCRIPTION:RUNTIME' ? { success: true, runtime: { version: 1, revision: 0, entries: [] } } : { success: true, groups: [group] });
  act(() => root.render(<SourceSubscriptions mode="discoveries" refreshKey={0} />)); await flush();
  expect(host.textContent).toContain('已按作品依据自动关联');
  expect(host.querySelector('[data-source-discovery-group]')?.textContent).not.toContain('已手动关联');
  await click('整组标为已读');
  expect(send).toHaveBeenCalledWith({ type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key: group.key, field: 'isRead', value: true, expectedMembers: group.members, expectedGroupToken: group.token });
});
