/**
 * @file stripchatFollowsHandler.test.ts
 * @description StripChat 关注页采集后台入口的边界：谁能调、调哪儿、回传前按白名单重建
 *
 * 人名/编号/地址均为合成假值（zqfake- 前缀）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runStripchatFollowsCollect, STRIPCHAT_FOLLOWS_MESSAGE_TYPE } from '../../apps/extension/src/apps/background/stripchatFollowsHandler';
import { isStripchatFollowsRequest } from '../../apps/extension/src/shared/protocols/stripchatFollowsMessage';
import { collectStripchatFollows } from '../../apps/extension/src/features/siteSupport/adapters/stripchatFollows';

function fakeCollection() {
  return {
    schemaVersion: 1,
    containerFound: true,
    renderedCount: 2,
    items: [
      { userName: 'zqfake-alpha', platformStableId: '70000001', profileUrl: 'https://www.stripchat.com/zqfake-alpha', avatarUrl: 'https://img.fake-cdn.example/1/2/3.jpg', displayName: 'Zqfake Alpha' },
      { userName: 'zqfake-beta', platformStableId: '70000002' },
    ],
    missingStableId: 0,
    missingUserName: 0,
    duplicateDropped: 0,
    announcedTotal: 2,
    morePending: false,
    truncated: false,
    rounds: 3,
  };
}

function makeStub(opts: { tabUrl?: string; result?: unknown } = {}) {
  const executeScript = vi.fn(async () => [{ result: opts.result ?? fakeCollection() }]);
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
const dashboardSender = () => sender('chrome-extension://test-extension-id/dashboard.html');

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('StripChat 关注页采集后台入口', () => {
  it('扩展页面发起时注入当前活动标签页，采集结果原样带回', async () => {
    const stub = makeStub();
    const response = await runStripchatFollowsCollect({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE }, dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.host).toBe('zh.stripchat.com');
    expect(response.collection.items).toHaveLength(2);
    expect(stub.executeScript).toHaveBeenCalledTimes(1);
    const call = stub.executeScript.mock.calls[0]?.[0] as { target: { tabId: number }; func: unknown };
    expect(call.target.tabId).toBe(7);
    expect(call.func).toBe(collectStripchatFollows);
  });

  it('采集节奏参数透传给注入函数；root 这类不可序列化入参被契约挡住', async () => {
    const stub = makeStub();
    await runStripchatFollowsCollect(
      { type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, maxRounds: 5, settleMs: 100, stableRounds: 2, scroll: 'none' },
      dashboardSender(),
    );
    const call = stub.executeScript.mock.calls[0]?.[0] as { args: unknown[] };
    expect(call.args[0]).toEqual({ maxRounds: 5, settleMs: 100, stableRounds: 2, scroll: 'none' });
    expect(isStripchatFollowsRequest({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, root: {} })).toBe(false);
    expect(isStripchatFollowsRequest({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, maxRounds: -2 })).toBe(false);
    expect(isStripchatFollowsRequest({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, scroll: 'teleport' })).toBe(false);
  });

  it('网页内容脚本没有这个入口', async () => {
    const stub = makeStub();
    const response = await runStripchatFollowsCollect(
      { type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE },
      { id: 'someone-else', url: 'https://zh.stripchat.com/favorites' } as chrome.runtime.MessageSender,
    );
    expect(response).toEqual({ ok: false, reason: 'not-extension-page' });
    expect(stub.executeScript).not.toHaveBeenCalled();
  });

  it('活动标签页不在 stripchat 域族内就不注入（仿冒域与 http 都挡）', async () => {
    for (const tabUrl of [
      'https://evilstripchat.com/favorites',
      'https://stripchat.com.evil.io/favorites',
      'http://zh.stripchat.com/favorites',
      'https://javdb.com/favorites',
      'chrome://settings',
    ]) {
      const stub = makeStub({ tabUrl });
      const response = await runStripchatFollowsCollect({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE }, dashboardSender());
      expect(response).toEqual({ ok: false, reason: 'not-stripchat-tab' });
      expect(stub.executeScript).not.toHaveBeenCalled();
    }
  });

  it('回传前按白名单重建：条目上多出来的字段与形状不对的值都带不出来', async () => {
    const smuggled = {
      ...fakeCollection(),
      secretTopLevel: '整段偷带',
      items: [
        { userName: 'zqfake-alpha', platformStableId: '70000001', secret: '条目偷带', avatarUrl: 'javascript:alert(1)' },
        { userName: 'zqfake/bad/path', platformStableId: '70000002' },
        { userName: 'zqfake-huge', platformStableId: '9'.repeat(40) },
        { userName: 'zqfake-ok', platformStableId: '70000004', announcedTotal: 99 },
      ],
      announcedTotal: 'not-a-number',
    };
    makeStub({ result: smuggled });
    const response = await runStripchatFollowsCollect({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE }, dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const json = JSON.stringify(response);
    expect(json).not.toContain('整段偷带');
    expect(json).not.toContain('条目偷带');
    expect(json).not.toContain('javascript:');
    const names = response.collection.items.map(item => item.userName);
    expect(names).toEqual(['zqfake-alpha', 'zqfake-huge', 'zqfake-ok']);
    expect(response.collection.items.map(item => item.platformStableId)).toEqual(['70000001', undefined, '70000004']);
    expect(response.collection.announcedTotal).toBeNull();
    expect(response.collection.schemaVersion).toBe(1);
  });

  it('注入失败只回原因码，不回显异常文本', async () => {
    vi.stubGlobal('chrome', {
      runtime: { id: 'test-extension-id', getURL: (p: string) => `chrome-extension://test-extension-id/${p}` },
      tabs: { query: vi.fn(async () => [{ id: 7, url: 'https://zh.stripchat.com/favorites' }]) },
      scripting: { executeScript: vi.fn(async () => { throw new Error('https://zh.stripchat.com/favorites 注入失败: Token zqfake-secret'); }) },
    });
    const response = await runStripchatFollowsCollect({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE }, dashboardSender());
    expect(response).toEqual({ ok: false, reason: 'collect-failed' });
  });

  it('结果形状不对（缺计数字段 / items 不是数组）按 collect-failed 处理', async () => {
    makeStub({ result: { containerFound: true } });
    expect(await runStripchatFollowsCollect({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE }, dashboardSender())).toEqual({ ok: false, reason: 'collect-failed' });
    makeStub({ result: { containerFound: true, renderedCount: 1, items: 'nope' } });
    expect(await runStripchatFollowsCollect({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE }, dashboardSender())).toEqual({ ok: false, reason: 'collect-failed' });
  });
});
