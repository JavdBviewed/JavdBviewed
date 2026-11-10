import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { SourceSubscriptions } from '../../apps/extension/src/apps/dashboard/pages/sources/SourceSubscriptions';
const send = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: send }));
let root: ReturnType<typeof createRoot>;let host: HTMLElement;
const item = { key: 'actor', ref: { siteId: 'javbus', kind: 'actor', externalId: 'a' }, name: 'Synthetic actor', url: 'https://javbus.test/star/a', enabled: true, revision: 1 };
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); }); };
beforeEach(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;send.mockReset();host = document.createElement('div');document.body.append(host);root = createRoot(host); });
afterEach(() => { act(() => root.unmount());host.remove(); });
async function click(text: string) { await act(async () => { (Array.from(host.querySelectorAll('button')).find(button => button.textContent === text) as HTMLButtonElement).click(); });await flush(); }
describe('source subscription Dashboard feedback', () => {
  it('retains the error while refreshing a persisted partial checkpoint and clears the running notice', async () => {
    send.mockResolvedValueOnce({ success: true, subscriptions: [item] }).mockResolvedValueOnce({ success: false, error: '页面读取失败' }).mockResolvedValueOnce({ success: true, subscriptions: [{ ...item, scan: { pages: 1, status: 'partial' } }] });
    act(() => root.render(<SourceSubscriptions mode="subscriptions" refreshKey={0} />));await flush();await click('检查作品');
    expect(host.textContent).toContain('页面读取失败');expect(host.textContent).toContain('已检查 1 页');expect(host.textContent).toContain('继续检查');expect(host.textContent).not.toContain('正在检查演员页面');
  });
  it('allows a stop while a scan is pending and does not add a second scan request', async () => {
    let finish!: (value: unknown) => void;
    send.mockImplementation(async (request: any) => {
      if (request.type === 'SOURCE_SUBSCRIPTION:SCAN') return new Promise(resolve => { finish = resolve; });
      if (request.type === 'SOURCE_SUBSCRIPTION:STOP') return { success: true, notice: '已停止' };
      return { success: true, subscriptions: [item] };
    });
    act(() => root.render(<SourceSubscriptions mode="subscriptions" refreshKey={0} />));await flush();await click('检查作品');
    const scan = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '检查作品')!;expect(scan.disabled).toBe(true);
    await click('停止本次检查');expect(send.mock.calls.some(([request]) => request.type === 'SOURCE_SUBSCRIPTION:STOP')).toBe(true);
    await act(async () => finish({ success: false, error: '检查已停止' }));await flush();expect(host.textContent).not.toContain('停止本次检查');
  });
});
