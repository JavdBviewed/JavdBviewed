import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActorSubscriptionController } from '../../apps/extension/src/features/sourceSubscriptions/content';
import type { SitePage } from '../../apps/extension/src/features/siteSupport';
const send = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: send }));
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
function page(id = 'a'): SitePage {
  const host = document.createElement('h3');host.textContent = 'Synthetic actor';document.body.append(host);
  return { snapshot: { kind: 'actor', context: { siteId: 'javbus', origin: 'https://javbus.test', url: `https://javbus.test/star/${id}`, locale: 'und', pageInstanceId: 'test', route: { kind: 'actor', mainId: id } }, subject: { siteId: 'javbus', kind: 'actor', externalId: id }, movies: [], coverage: 'partial' }, bindings: { actor: { name: 'Synthetic actor', host }, movies: [] } };
}
const panel = () => document.querySelector('[data-source-subscription]')!.shadowRoot!;
beforeEach(() => { document.body.innerHTML = '';send.mockReset();Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: { getURL: (p: string) => `chrome-extension://test/${p}` } } }); });
describe('actor subscription controls', () => {
  it('subscribes only after an explicit action and exposes the discovery center', async () => {
    send.mockResolvedValueOnce({ success: true });
    const controller = createActorSubscriptionController();controller.update(page());await flush();
    expect(send).toHaveBeenCalledTimes(1);expect(panel().textContent).toContain('订阅演员');
    send.mockResolvedValueOnce({ success: true, subscription: { revision: 1, enabled: true } });
    (panel().querySelector('button') as HTMLButtonElement).click();await flush();
    expect(send.mock.calls[1][0]).toMatchObject({ type: 'SOURCE_SUBSCRIPTION:SET', ref: { externalId: 'a', kind: 'actor' }, expectedRevision: 0 });
    expect(panel().textContent).toContain('暂停订阅');
    // 演员订阅的管理控件 12-06 搬到演员库页，这条「管理这一站的演员订阅」跟着改落点。
    // 12-13 锚点改名：地址栏写 canonical 的 tab-info-actors，旧地址 #tab-actors 仍会落到同一页。
    expect(panel().querySelector('a')?.href).toContain('#tab-info-actors');
    controller.dispose();expect(document.querySelector('[data-source-subscription]')).toBeNull();
  });
  it('ignores a stale read after the actor page changes and provides a retry on failure', async () => {
    let old!: (value: unknown) => void;send.mockImplementationOnce(() => new Promise(resolve => { old = resolve; })).mockResolvedValueOnce({ success: false, error: 'Read failed' });
    const controller = createActorSubscriptionController();controller.update(page('a'));controller.update(page('b'));await flush();
    old({ success: true, subscription: { enabled: true, revision: 90 } });await flush();
    expect(panel().textContent).toContain('重试');expect(panel().textContent).not.toContain('暂停订阅');controller.dispose();
  });
});
