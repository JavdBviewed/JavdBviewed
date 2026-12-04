/**
 * @file sourceSubscriptionSetPayloadLock.test.ts
 * @description 行为锁：演员页订阅面板发给后台的 SOURCE_SUBSCRIPTION:SET 载荷，键集必须逐字段等于订阅协议白名单。
 *              这条用例不 mock 消息封装层——用真实 chrome 消息口接下载荷，再交给真 parser 复核，
 *              因为把消息口 mock 掉的用例对载荷里多出来的键完全不敏感，只有真 parser 才会拒。
 *              11-21 起面板把整份页面状态（含只用于主题的 context）展开进载荷，协议对多余键直接抛错，
 *              用户点「订阅演员」必然停在「订阅保存失败，请刷新订阅后重试。」
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActorSubscriptionController } from '../../apps/extension/src/features/sourceSubscriptions/content';
import { sendRuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';
import { parseSourceSubscriptionRequest } from '../../apps/extension/src/shared/protocols/sourceSubscription';
import type { SitePage } from '../../apps/extension/src/features/siteSupport';

/** 协议里 SOURCE_SUBSCRIPTION:SET 允许的键：type 加 6 个必填，该类型没有可选键。 */
const SET_ALLOWED_KEYS: readonly string[] = ['type', 'ref', 'name', 'url', 'enabled', 'removed', 'expectedRevision'];
/** ActorRef 的白名单：面板本地拼出的 ref 也只许有这三键。 */
const ACTOR_REF_KEYS: readonly string[] = ['externalId', 'kind', 'siteId'];

/** 真消息口接到的每一条消息；不使用任何 sendRuntimeMessage 替身。 */
const sentMessages: unknown[] = [];
/** 按点击顺序排好的写入回执。 */
let writeResponses: Record<string, unknown>[] = [];

function stubChromeRuntime(): void {
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        id: 'test-runtime',
        lastError: null,
        getURL: (path: string) => `chrome-extension://test-runtime/${path}`,
        sendMessage: (message: unknown, callback?: (response: unknown) => void) => {
          sentMessages.push(message);
          const row = message as { type?: string };
          const response = row?.type === 'SOURCE_SUBSCRIPTION:SET' ? writeResponses.shift() ?? { success: true } : { success: true };
          // 与 runtimeMessages.ts 的约定一致：同步回调，由封装层负责 resolve。
          callback?.(response);
        },
      },
    },
  });
}

function actorPage(id = 'a'): SitePage {
  const host = document.createElement('h3');
  host.textContent = 'Synthetic actor';
  document.body.append(host);
  return {
    snapshot: {
      kind: 'actor',
      context: { siteId: 'javbus', origin: 'https://javbus.test', url: `https://javbus.test/star/${id}`, locale: 'und', pageInstanceId: 'test', route: { kind: 'actor', mainId: id } },
      subject: { siteId: 'javbus', kind: 'actor', externalId: id },
      movies: [],
      coverage: 'partial',
    },
    bindings: { actor: { name: 'Synthetic actor', host }, movies: [] },
  };
}

function panelRoot(): ShadowRoot | undefined {
  return document.querySelector('[data-source-subscription]')?.shadowRoot ?? undefined;
}

function buttonByLabel(label: string): HTMLButtonElement | undefined {
  const shadow = panelRoot();
  if (!shadow) return undefined;
  for (const element of Array.from(shadow.querySelectorAll('button'))) {
    if (element.textContent?.trim() === label) return element as HTMLButtonElement;
  }
  return undefined;
}

/** 面板用微任务串起读取与保存，逐个让位即可落定。 */
async function flush(): Promise<void> {
  for (let round = 0; round < 8; round++) await Promise.resolve();
}

function setPayloads(): Record<string, unknown>[] {
  return sentMessages.filter(message => (message as { type?: string })?.type === 'SOURCE_SUBSCRIPTION:SET') as Record<string, unknown>[];
}

beforeEach(() => {
  document.body.innerHTML = '';
  sentMessages.length = 0;
  writeResponses = [];
  stubChromeRuntime();
});

describe('订阅面板的 SET 载荷必须过真 parser', () => {
  it('订阅、暂停、取消三条写入的载荷键集都等于协议白名单，且不含 context', async () => {
    const controller = createActorSubscriptionController();
    controller.update(actorPage());
    await flush();

    // 载入即读一次订阅状态，确认面板已就绪并出现「订阅演员」。
    expect(sentMessages.some(message => (message as { type?: string })?.type === 'SOURCE_SUBSCRIPTION:GET')).toBe(true);
    expect(panelRoot()?.textContent).toContain('订阅演员');

    // 三条写入路径都要过同一把锁：订阅 → 暂停 → 取消。
    writeResponses = [
      { success: true, subscription: { revision: 1, enabled: true } },
      { success: true, subscription: { revision: 2, enabled: false } },
      { success: true, subscription: { revision: 3, enabled: false, removedAt: 1730000000000 } },
    ];
    buttonByLabel('订阅演员')?.click();
    await flush();
    expect(panelRoot()?.textContent).toContain('暂停订阅');
    buttonByLabel('暂停订阅')?.click();
    await flush();
    expect(panelRoot()?.textContent).toContain('恢复订阅');
    buttonByLabel('取消订阅')?.click();
    await flush();
    expect(panelRoot()?.textContent).toContain('已取消订阅，已有发现保留；可以随时重新订阅。');

    const writes = setPayloads();
    expect(writes).toHaveLength(3);
    // 每条写入的期望值：首点用「尚无订阅」的版本 0，其后跟着上一次回执里的版本走。
    const expectation = [
      { enabled: true, removed: false, expectedRevision: 0 },
      { enabled: false, removed: false, expectedRevision: 1 },
      { enabled: false, removed: true, expectedRevision: 2 },
    ];
    for (const [index, payload] of writes.entries()) {
      const keys = Object.keys(payload);
      // 真 parser 必须原样收下——它见到白名单之外的键就直接抛「订阅字段无效」。
      expect(() => parseSourceSubscriptionRequest(payload)).not.toThrow();
      expect(keys.sort()).toEqual([...SET_ALLOWED_KEYS].sort());
      expect(keys).not.toContain('context');
      expect(Object.keys(payload.ref as Record<string, unknown>).sort()).toEqual([...ACTOR_REF_KEYS].sort());
      expect(payload.type).toBe('SOURCE_SUBSCRIPTION:SET');
      expect(payload.name).toBe('Synthetic actor');
      expect(payload.url).toBe('https://javbus.test/star/a');
      expect(payload).toEqual({ type: 'SOURCE_SUBSCRIPTION:SET', ref: { siteId: 'javbus', kind: 'actor', externalId: 'a' }, name: 'Synthetic actor', url: 'https://javbus.test/star/a', ...expectation[index] });
    }
    controller.dispose();
  });

  it('主题需要的 context 只留在本地，任何一条出站消息都不带它', async () => {
    const controller = createActorSubscriptionController();
    writeResponses = [{ success: true, subscription: { revision: 1, enabled: true } }];
    controller.update(actorPage());
    await flush();
    buttonByLabel('订阅演员')?.click();
    await flush();
    for (const message of sentMessages) {
      const keys = Object.keys(message as Record<string, unknown>);
      expect(keys).not.toContain('context');
      expect(keys).not.toContain('snapshot');
      expect(JSON.stringify(message)).not.toContain('pageInstanceId');
    }
    // 面板仍要能按站点能力位出白天主题，所以 context 得留在页面上；订阅成功的文案即为证。
    expect(panelRoot()?.textContent).toContain('已订阅此演员，可在新作品中心检查更新。');
    // 这条锁的全部价值在于它走的是真消息口和真 parser，一旦被 mock 掉就形同虚设。
    expect(vi.isMockFunction(sendRuntimeMessage)).toBe(false);
    controller.dispose();
  });
});
