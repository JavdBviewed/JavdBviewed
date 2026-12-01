/**
 * @file siteStructureProbeHandler.test.ts
 * @description 结构探针入口的边界：只接受扩展自身页面，结果里没有页面内容
 * @module tests/extension
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSiteStructureProbe } from '../../apps/extension/src/apps/background/siteStructureProbeHandler';
import { STRUCTURE_PROBE_MESSAGE_TYPE } from '../../apps/extension/src/shared/protocols/structureProbeMessage';
import { probeStructure } from '../../apps/extension/src/features/siteSupport/domain/structureProbe';

const SECRET = '页面里的秘密用户名';

function fakeDomResult(): ReturnType<typeof probeStructure> {
  return {
    schemaVersion: 1,
    page: { host: 'zh.stripchat.com', pathSegmentCount: 1, pathSegmentShapes: ['word'], hasQuery: false, hasHash: false },
    candidates: [{
      path: ['div.stream-list'],
      itemTag: 'div',
      itemCount: 4,
      itemClassNames: ['model'],
      itemAttributeNames: ['data-testid'],
      itemFieldCounts: [3, 3, 3, 2],
      itemChildTagCounts: { a: 4, img: 4 },
      itemChildAttributeNames: ['class', 'href', 'src'],
    }],
    scannedElementCount: 40,
  };
}

function makeStub(opts: { senderUrl?: string; tabUrl?: string; result?: unknown } = {}) {
  const executeScript = vi.fn(async () => [{ result: opts.result ?? fakeDomResult() }]);
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) => `chrome-extension://test-extension-id/${path}`,
      lastError: undefined,
    },
    tabs: {
      query: vi.fn(async () => [{ id: 7, url: opts.tabUrl ?? 'https://zh.stripchat.com/favorites' }]),
    },
    scripting: { executeScript },
  });
  return { executeScript };
}

const sender = (url: string) => ({ id: 'test-extension-id', url, tab: { id: 7 } }) as chrome.runtime.MessageSender;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('结构探针后台入口', () => {
  it('扩展页面发起时注入当前活动标签页并回传结构', async () => {
    const stub = makeStub();

    const response = await runSiteStructureProbe({ type: STRUCTURE_PROBE_MESSAGE_TYPE }, sender('chrome-extension://test-extension-id/dashboard.html'));

    expect(response.ok).toBe(true);
    expect(stub.executeScript).toHaveBeenCalledTimes(1);
    const call = stub.executeScript.mock.calls[0]?.[0] as { target: { tabId: number }; func: unknown };
    expect(call.target.tabId).toBe(7);
    expect(typeof call.func).toBe('function');
  });

  it('网页内容脚本没有这个入口', async () => {
    makeStub();

    const response = await runSiteStructureProbe(
      { type: STRUCTURE_PROBE_MESSAGE_TYPE },
      { id: 'someone-else', url: 'https://evil.example/page' } as chrome.runtime.MessageSender,
    );

    expect(response).toEqual({ ok: false, reason: 'not-extension-page' });
  });

  it('非本扩展 id 的发送方一样拒绝', async () => {
    const stub = makeStub();

    const response = await runSiteStructureProbe(
      { type: STRUCTURE_PROBE_MESSAGE_TYPE },
      { id: 'other-extension', url: 'chrome-extension://other-extension/x.html' } as chrome.runtime.MessageSender,
    );

    expect(response).toEqual({ ok: false, reason: 'not-extension-page' });
    expect(stub.executeScript).not.toHaveBeenCalled();
  });

  it('目标是浏览器内部页时不注入', async () => {
    makeStub({ tabUrl: 'chrome://settings' });

    const response = await runSiteStructureProbe({ type: STRUCTURE_PROBE_MESSAGE_TYPE }, sender('chrome-extension://test-extension-id/dashboard.html'));

    expect(response).toEqual({ ok: false, reason: 'no-active-tab' });
  });

  it('回传内容里没有任何文本内容或链接', async () => {
    makeStub({ result: { ...fakeDomResult(), leaked: SECRET } });

    const response = await runSiteStructureProbe({ type: STRUCTURE_PROBE_MESSAGE_TYPE }, sender('chrome-extension://test-extension-id/dashboard.html'));

    // 探针函数本身不产出文本字段；多塞的字段也不会被复制过来
    expect(JSON.stringify(response)).not.toContain(SECRET);
    if (response.ok) {
      expect(Object.keys(response.result).sort()).toEqual(['candidates', 'page', 'scannedElementCount', 'schemaVersion']);
    }
  });

  it('门槛参数原样带进注入调用', async () => {
    const stub = makeStub();

    await runSiteStructureProbe({ type: STRUCTURE_PROBE_MESSAGE_TYPE, minItems: 6, maxCandidates: 3 }, sender('chrome-extension://test-extension-id/dashboard.html'));

    const call = stub.executeScript.mock.calls[0]?.[0] as { args: Array<Record<string, unknown>> };
    expect(call.args[0]).toMatchObject({ minItems: 6, maxCandidates: 3 });
  });

  it('乱传消息类型不当入口', async () => {
    const stub = makeStub();

    const response = await runSiteStructureProbe({ type: 'SITE:STRUCTURE_PROBE', minItems: -1 }, sender('chrome-extension://test-extension-id/dashboard.html'));

    expect(response).toEqual({ ok: false, reason: 'probe-failed' });
    expect(stub.executeScript).not.toHaveBeenCalled();
  });
});
