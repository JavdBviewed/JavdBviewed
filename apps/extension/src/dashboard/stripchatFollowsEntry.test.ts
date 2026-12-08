/**
 * @file stripchatFollowsEntry.test.ts
 * @description 关注页采集入口：默认只报数（不采、不写），collect 才采，apply 才写，写之前先出提示
 * @module dashboard
 *
 * 三条硬要求写在这里当锁：
 *   1. 不带参数的调用一个请求都不发、演员库一条都不动；
 *   2. 只有传 apply 才写，且写之前那条提示（改哪张表、影响多少条）必须先打出来；
 *   3. 计划不可信（没滚完）时不写，也不该打「开始写入」的提示——没写就别说要写。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildStripchatWriteNotice,
  describeStripchatFollowPreview,
  runStripchatFollowEntry,
  ACTORS_TABLE_LABEL,
} from './stripchatFollowsEntry';
import { STRIPCHAT_FOLLOWS_MESSAGE_TYPE } from '../shared/protocols/stripchatFollowsMessage';
import { STRIPCHAT_FOLLOWS_URL } from '../features/siteSupport/adapters/stripchat';
import type { ActorRecord } from '../types';

/** 采集回传的形状（与后台回给入口的那一份一致）。 */
function collection(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    containerFound: true,
    renderedCount: 3,
    items: [
      { userName: 'zqfake-alpha', platformStableId: '70000001' },
      { userName: 'zqfake-beta', platformStableId: '70000002' },
      { userName: 'zqfake-gamma', platformStableId: '70000003' },
    ],
    missingStableId: 0,
    missingUserName: 0,
    duplicateDropped: 0,
    announcedTotal: 3,
    morePending: false,
    truncated: false,
    rounds: 4,
    finished: true,
    finishedBy: 'bottom-stable',
    ...overrides,
  };
}

function tabTrace() {
  return {
    level: 'existing-tab',
    openedBy: 'user',
    tabId: 7,
    tabClosed: false,
    pageReached: true,
    containerFound: true,
    anchor: 'FavoritesList',
    probes: 1,
    readyWaitMs: 0,
    visibility: 'visible',
    rounds: 4,
    finished: true,
    finishedBy: 'bottom-stable',
    itemCount: 3,
    renderedCount: 3,
    announcedTotal: 3,
    morePending: false,
    truncated: false,
    steps: ['一级：用已经开着的关注页标签'],
  };
}

/**
 * 造一套替身：chrome.runtime 负责消息，演员库用一张内存表当「库里的表」。
 * 表里原有几条、跑完剩几条，用例直接数 length。
 */
function makeEnv(seed: ActorRecord[] = [], opts: { finished?: boolean } = {}) {
  const table: ActorRecord[] = [...seed];
  const events: Array<{ kind: 'message' | 'put' | 'log'; detail: string }> = [];

  const sendMessage = vi.fn((message: { type?: string; payload?: any }, callback: (value: unknown) => void) => {
    events.push({ kind: 'message', detail: String(message?.type ?? '') });
    if (message?.type === STRIPCHAT_FOLLOWS_MESSAGE_TYPE) {
      callback({
        ok: true,
        collection: collection(opts.finished === false ? { finished: false, finishedBy: 'hit-limit' } : {}),
        host: 'www.stripchat.com',
        tab: tabTrace(),
      });
      return;
    }
    if (message?.type === 'DB:ACTORS_QUERY') {
      const offset = Number(message.payload?.offset ?? 0);
      const limit = Number(message.payload?.limit ?? 500);
      callback({ success: true, items: table.slice(offset, offset + limit), total: table.length });
      return;
    }
    if (message?.type === 'DB:ACTORS_PUT') {
      const record = message.payload?.record as ActorRecord;
      events.push({ kind: 'put', detail: String(record?.id ?? '') });
      table.push(record);
      callback({ success: true });
      return;
    }
    callback({ success: true });
  });

  vi.stubGlobal('chrome', {
    runtime: { id: 'test-extension-id', getURL: (path: string) => `chrome-extension://test-extension-id/${path}`, sendMessage, lastError: undefined },
  });

  return { table, events, sendMessage };
}

/** 把控制台上的那行提示截下来（默认走 console.log）。 */
function captureConsole(onLine?: (line: string) => void) {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    const line = args.map(item => String(item)).join(' ');
    lines.push(line);
    onLine?.(line);
  };
  return { lines, restore: () => { console.log = original; } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('默认只报数：不采、不写', () => {
  it('不带参数时一条消息都不发，演员库行数前后一致', async () => {
    const env = makeEnv();
    const before = env.table.length;
    const result = await runStripchatFollowEntry();
    expect(env.sendMessage).not.toHaveBeenCalled();
    expect(env.events).toEqual([]);
    expect(env.table.length).toBe(before);
    expect(env.table.length).toBe(0);
    expect(result.ok).toBe(true);
    if (!result.ok || !('mode' in result)) throw new Error('默认调用应当回预演结果');
    expect(result.mode).toBe('preview');
    expect(result.applied).toBe(false);
    expect(result.written).toBe(0);
  });

  it('预演里写清会请求的地址、次数与要改的表', () => {
    const preview = describeStripchatFollowPreview();
    expect(preview.requests).toHaveLength(1);
    expect(preview.requests[0].url).toBe(STRIPCHAT_FOLLOWS_URL);
    expect(preview.requests[0].times).toContain('1 次页面加载');
    expect(preview.writes.table).toBe(ACTORS_TABLE_LABEL);
    expect(preview.writes.what).toContain('apply');
  });

  it('显式给 apply: false 也不算同意，仍然只报数', async () => {
    const env = makeEnv();
    const result = await runStripchatFollowEntry({ apply: false });
    expect(env.sendMessage).not.toHaveBeenCalled();
    expect(result.ok && 'mode' in result && result.mode).toBe('preview');
  });
});

describe('collect 才真去读关注页，读完还是不写', () => {
  it('传 collect 才发采集消息，且一次都不改演员库', async () => {
    const env = makeEnv();
    const before = env.table.length;
    const result = await runStripchatFollowEntry({ collect: true });
    const collectionCalls = env.events.filter(item => item.kind === 'message' && item.detail === STRIPCHAT_FOLLOWS_MESSAGE_TYPE);
    expect(collectionCalls).toHaveLength(1);
    expect(env.events.some(item => item.kind === 'put')).toBe(false);
    expect(env.table.length).toBe(before);
    expect(result.ok).toBe(true);
    if (!result.ok || 'mode' in result) throw new Error('collect 应当回采集结果而不是预演');
    expect(result.applied).toBe(false);
    expect(result.written).toBe(0);
    expect(result.plan.creates.length).toBe(3);
  });
});

describe('apply 才写，写之前先出人能看懂的提示', () => {
  it('传 apply 才写，提示里写明改哪张表与影响多少条，且提示先于第一条写入', async () => {
    const env = makeEnv();
    // 提示与控制台共用一条事件流，才能断言「提示先于写入」
    const console_ = captureConsole((line) => env.events.push({ kind: 'log', detail: line }));
    try {
      const before = env.table.length;
      const result = await runStripchatFollowEntry({ apply: true });
      const after = env.table.length;

      expect(result.ok).toBe(true);
      if (!result.ok || 'mode' in result) throw new Error('apply 应当回采集结果');
      expect(result.applied).toBe(true);
      expect(result.written).toBe(3);
      expect(after - before).toBe(3);

      // 提示原文：改哪张表、新建几条、更新几条、共几条
      const expected = buildStripchatWriteNotice(result.plan);
      expect(expected).toContain(ACTORS_TABLE_LABEL);
      expect(expected).toContain('新建 3 条');
      expect(expected).toContain('共 3 条');
      expect(result.notice).toBe(expected);
      expect(console_.lines).toContain(expected);

      // 先出提示，再写：提示在事件流里的位置必须排在第一条 put 之前
      const noticeAt = env.events.findIndex(item => item.kind === 'log' && item.detail === expected);
      const firstPutAt = env.events.findIndex(item => item.kind === 'put');
      expect(noticeAt).toBeGreaterThanOrEqual(0);
      expect(firstPutAt).toBeGreaterThanOrEqual(0);
      expect(noticeAt).toBeLessThan(firstPutAt);
    } finally {
      console_.restore();
    }
  });

  it('计划不可信（没滚完）时不写，也不打「开始写入」的提示', async () => {
    const env = makeEnv([], { finished: false });
    const console_ = captureConsole();
    try {
      const before = env.table.length;
      const result = await runStripchatFollowEntry({ apply: true });
      expect(env.table.length).toBe(before);
      expect(env.events.some(item => item.kind === 'put')).toBe(false);
      expect(console_.lines.filter(line => line.includes('开始写入'))).toEqual([]);
      if (!result.ok || 'mode' in result) throw new Error('应当回采集结果');
      expect(result.applied).toBe(false);
      expect(result.written).toBe(0);
      expect(result.notice).toBeUndefined();
      expect(result.plan.trusted).toBe(false);
    } finally {
      console_.restore();
    }
  });
});