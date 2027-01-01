/**
 * @file messageCenterAllView.test.ts
 * @description 「查看全部消息」DOM 测试：入口、全量列表与面板一致、筛选搜索分组、已读删除、返回与 Esc
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../apps/extension/src/features/cloudSync', () => ({
  loadCloudSettings: vi.fn(async () => ({ baseUrl: '' })),
  loadCloudSession: vi.fn(async () => null),
}));
vi.mock('../../apps/extension/src/platform/network', () => ({
  buildServerApiUrl: vi.fn(async (path: string) => `https://official.test${path}`),
}));

import {
  createMessageCenterPanel,
  type MessageCenterPanelController,
  type MessageCenterPanelDeps,
} from '../../apps/extension/src/features/messageCenter/ui/messageCenterPanel';
import { countUnread, isMessageUnread } from '../../apps/extension/src/features/messageCenter/domain/messageQueries';
import type {
  ClientMessage,
  MessageCenterSnapshot,
} from '../../apps/extension/src/features/messageCenter/domain/types';

const NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();

function client(overrides: Partial<ClientMessage> = {}): ClientMessage {
  const id = overrides.id ?? 'm1';
  const source = overrides.source ?? 'official';
  return {
    source,
    id,
    key: `${source}:${id}`,
    revision: 1,
    kind: 'announcement',
    severity: 'normal',
    title: '标题',
    body: '正文',
    links: [],
    publishedAt: NOW - 3_600_000,
    expired: false,
    recall: 'none',
    ...overrides,
  };
}

function snapshot(partial: Partial<MessageCenterSnapshot> = {}): MessageCenterSnapshot {
  const messages = partial.messages ?? [];
  const readKeys = partial.readKeys ?? {};
  const hiddenKeys = partial.hiddenKeys ?? {};
  const unread = partial.unread ?? countUnread(messages, { readKeys, hiddenKeys });
  return {
    messages,
    readKeys,
    hiddenKeys,
    unread,
    sourceStatus: { official: 'ok', cloud: 'ok' },
    sourceErrors: {},
    staleSources: [],
    missingSources: [],
    fetchedAt: NOW,
    hasCache: true,
    ...partial,
  };
}

interface Harness {
  panel: MessageCenterPanelController;
  state: { snapshot: MessageCenterSnapshot };
  deps: MessageCenterPanelDeps;
}

function createHarness(initial: MessageCenterSnapshot): Harness {
  const state = { snapshot: initial };

  const applyReadKeys = (readKeys: Record<string, number>): MessageCenterSnapshot => {
    const next = {
      ...state.snapshot,
      readKeys,
      unread: countUnread(state.snapshot.messages, { readKeys, hiddenKeys: state.snapshot.hiddenKeys }),
    };
    state.snapshot = next;
    return next;
  };

  const deps: MessageCenterPanelDeps = {
    loadSnapshot: vi.fn(async () => state.snapshot),
    refresh: vi.fn(async () => state.snapshot),
    markRead: vi.fn(async (key: string) => applyReadKeys({ ...state.snapshot.readKeys, [key]: NOW })),
    markUnread: vi.fn(async (key: string) => {
      const next = { ...state.snapshot.readKeys };
      delete next[key];
      return applyReadKeys(next);
    }),
    markAllRead: vi.fn(async () => {
      const next = { ...state.snapshot.readKeys };
      for (const message of state.snapshot.messages) {
        if (isMessageUnread(message, { readKeys: next, hiddenKeys: state.snapshot.hiddenKeys })) {
          next[message.key] = NOW;
        }
      }
      return applyReadKeys(next);
    }),
    deleteLocal: vi.fn(async (key: string) => {
      const hiddenKeys = { ...state.snapshot.hiddenKeys, [key]: NOW };
      const messages = state.snapshot.messages.filter(message => message.key !== key);
      state.snapshot = {
        ...state.snapshot,
        messages,
        hiddenKeys,
        unread: countUnread(messages, { readKeys: state.snapshot.readKeys, hiddenKeys }),
      };
      return state.snapshot;
    }),
    now: () => NOW,
  };

  const panel = createMessageCenterPanel({ deps });
  return { panel, state, deps };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

let harness: Harness | null = null;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

afterEach(() => {
  harness?.panel.destroy();
  harness = null;
  document.body.innerHTML = '';
});

const allViewEl = (): HTMLElement => {
  const element = document.querySelector<HTMLElement>('[data-msgc-all]');
  if (!element) throw new Error('全部消息页没打开');
  return element;
};

const allOverlay = (): HTMLElement => {
  const element = document.getElementById('jdb-msgc-all-overlay');
  if (!element) throw new Error('全部消息页遮罩不存在');
  return element;
};

const q = <T extends Element = HTMLElement>(selector: string): T => {
  const element = allViewEl().querySelector<T>(selector);
  if (!element) throw new Error(`找不到 ${selector}`);
  return element;
};

const qa = (selector: string): HTMLElement[] =>
  Array.from(allViewEl().querySelectorAll<HTMLElement>(selector));

const keyList = (root: HTMLElement): Array<string | null> =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-msgc-key]'))
    .map(item => item.getAttribute('data-msgc-key'));

async function openAllThroughPanel(): Promise<void> {
  if (!harness) throw new Error('未初始化');
  if (!harness.panel.isOpen()) await harness.panel.open();
  await flush();
  const trigger = document.querySelector<HTMLButtonElement>('[data-msgc-panel] [data-msgc-action="open-all"]');
  if (!trigger) throw new Error('找不到「查看全部消息」入口');
  trigger.click();
  await flush();
}

describe('查看全部消息', () => {
  it('面板底部入口打开全屏页，列表项与面板一致，返回后页面关闭且面板保持关闭', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({ id: 'a1', title: '官方公告', publishedAt: NOW - 60_000 }),
        client({ id: 'c1', title: '云同步失败', source: 'cloud', publishedAt: NOW - 86_400_000 }),
        client({ id: 'o1', title: '更早的', publishedAt: new Date(2026, 11, 7, 20, 40).getTime() }),
      ],
    }));

    await harness.panel.open();
    await flush();
    const panelEl = document.querySelector<HTMLElement>('[data-msgc-panel]');
    if (!panelEl) throw new Error('面板没打开');
    const panelKeys = keyList(panelEl);
    expect(panelKeys).toHaveLength(3);

    const trigger = panelEl.querySelector<HTMLButtonElement>('[data-msgc-action="open-all"]');
    expect(trigger?.textContent).toBe('查看全部消息 ›');
    trigger?.click();
    await flush();

    expect(allOverlay().hidden).toBe(false);
    expect(allViewEl().textContent).toContain('全部消息');
    expect(keyList(allViewEl())).toEqual(panelKeys);
    expect(harness.panel.isOpen()).toBe(false);
    expect(document.querySelector<HTMLElement>('#jdb-msgc-overlay')?.hidden).toBe(true);

    // 同来源筛选、搜索与分组
    expect(q('[data-msgc-all-chip="all"]').textContent).toBe('全部 3');
    expect(q('[data-msgc-all-chip="unread"]').textContent).toBe('未读 3');
    expect(q('[data-msgc-all-chip="official"]').textContent).toBe('官方 2');
    expect(q('[data-msgc-all-chip="cloud"]').textContent).toBe('我的云 1');
    expect(allViewEl().textContent).toContain('今天');
    expect(allViewEl().textContent).toContain('昨天');
    expect(allViewEl().textContent).toContain('更早');

    q<HTMLButtonElement>('[data-msgc-all-chip="cloud"]').click();
    await flush();
    expect(qa('[data-msgc-key]').map(item => item.getAttribute('data-msgc-key'))).toEqual(['cloud:c1']);

    q<HTMLButtonElement>('[data-msgc-all-chip="all"]').click();
    await flush();
    const search = q<HTMLInputElement>('[data-msgc-all-search]');
    search.value = '版本';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('[data-msgc-state="filtered-empty"]').textContent).toContain('没有符合条件的消息');
    search.value = '官方公告';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(qa('[data-msgc-key]').map(item => item.getAttribute('data-msgc-key'))).toEqual(['official:a1']);

    // 返回按钮：页面关闭，面板没有被重新打开
    q<HTMLButtonElement>('[data-msgc-all-action="back"]').click();
    await flush();
    expect(allOverlay().hidden).toBe(true);
    expect(harness.panel.isOpen()).toBe(false);
  });

  it('展开正文即已读、标记未读、删除与全部已读都作用于同一份快照', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({ id: 'a1', title: '版本更新', body: '第一段内容\n\n第二段内容\n\n第三段内容' }),
        client({ id: 'a2', title: '另一条' }),
      ],
    }));

    await openAllThroughPanel();
    expect(q('[data-msgc-all-unread]').textContent).toBe('2 条 · 2 条未读');

    q<HTMLElement>('[data-msgc-key="official:a1"]').click();
    await flush();
    expect(harness?.deps.markRead).toHaveBeenCalledWith('official:a1');
    expect(q('[data-msgc-detail="official:a1"]').textContent).toContain('第三段内容');
    expect(q('[data-msgc-all-unread]').textContent).toBe('2 条 · 1 条未读');

    q<HTMLButtonElement>('[data-msgc-detail="official:a1"] [data-msgc-action="toggle-read"]').click();
    await flush();
    expect(harness?.deps.markUnread).toHaveBeenCalledWith('official:a1');
    expect(q('[data-msgc-all-unread]').textContent).toBe('2 条 · 2 条未读');

    q<HTMLButtonElement>('[data-msgc-detail="official:a1"] [data-msgc-action="delete"]').click();
    await flush();
    expect(harness?.deps.deleteLocal).toHaveBeenCalledWith('official:a1');
    expect(keyList(allViewEl())).toEqual(['official:a2']);

    q<HTMLButtonElement>('[data-msgc-all-action="mark-all"]').click();
    await flush();
    expect(q('[data-msgc-all-unread]').textContent).toBe('1 条 · 0 条未读');
  });

  it('Esc 关闭；键盘 ↑↓ 与 Enter 可用', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({ id: 'a1', title: '第一条', publishedAt: NOW - 1000 }),
        client({ id: 'a2', title: '第二条', publishedAt: NOW - 2000 }),
      ],
    }));

    await openAllThroughPanel();

    const items = qa('[data-msgc-key]');
    items[0]?.focus();
    items[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(qa('[data-msgc-key]')[1]);

    const second = qa('[data-msgc-key]')[1];
    if (!second) throw new Error('缺少第二条');
    second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(q('[data-msgc-detail="official:a2"]')).toBeTruthy();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(allOverlay().hidden).toBe(true);
    expect(harness.panel.isOpen()).toBe(false);
  });

  it('查看全部消息也支持列表行快捷删除，不展开正文', async () => {
    harness = createHarness(snapshot({
      messages: [client({ id: 'a1', title: '全屏快捷删' }), client({ id: 'a2', title: '保留' })],
    }));

    await openAllThroughPanel();
    const item = q<HTMLElement>('[data-msgc-key="official:a1"]');
    const quickDelete = item.querySelector<HTMLButtonElement>('[data-msgc-focus="quick-delete:official:a1"]');
    expect(quickDelete).not.toBeNull();
    quickDelete?.click();
    await flush();

    expect(harness.deps.deleteLocal).toHaveBeenCalledWith('official:a1');
    expect(harness.deps.markRead).not.toHaveBeenCalled();
    expect(keyList(allViewEl())).toEqual(['official:a2']);
    expect(q('[data-msgc-all-unread]').textContent).toBe('1 条 · 1 条未读');
  });
});
