/**
 * @file messageCenterPanel.test.ts
 * @description 消息中心面板 DOM 测试：列表与未读、就地展开、撤回/过期态、三态、分类搜索、键盘与已读动作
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
import {
  MESSAGE_CENTER_CSS,
  MESSAGE_CENTER_STYLE_ID,
  MESSAGE_SEVERITY_META,
} from '../../apps/extension/src/features/messageCenter/ui/messageCenterStyles';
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

function createHarness(
  initial: MessageCenterSnapshot,
  overrides: Partial<MessageCenterPanelDeps> = {},
): Harness {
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
      const messages = state.snapshot.messages.filter(message => message.key !== key);
      state.snapshot = {
        ...state.snapshot,
        messages,
        unread: countUnread(messages, { readKeys: state.snapshot.readKeys, hiddenKeys: state.snapshot.hiddenKeys }),
      };
      return state.snapshot;
    }),
    now: () => NOW,
    ...overrides,
  };

  const panel = createMessageCenterPanel({ deps });
  return { panel, state, deps };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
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
  document.documentElement.removeAttribute('data-theme');
  document.body.innerHTML = '';
});

const panelEl = (): HTMLElement => {
  const element = document.querySelector<HTMLElement>('[data-msgc-panel]');
  if (!element) throw new Error('面板没打开');
  return element;
};

const q = <T extends Element = HTMLElement>(selector: string): T => {
  const element = panelEl().querySelector<T>(selector);
  if (!element) throw new Error(`找不到 ${selector}`);
  return element;
};

const qa = (selector: string): HTMLElement[] => Array.from(panelEl().querySelectorAll<HTMLElement>(selector));

describe('消息中心面板', () => {
  it('打开后显示消息、未读数字、分组头、来源标签与 chip 数字', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({ id: 'a1', title: '官方公告', source: 'official', publishedAt: NOW - 60_000 }),
        client({ id: 'c1', title: '云同步失败', source: 'cloud', publishedAt: NOW - 86_400_000 }),
        client({ id: 'e1', title: '更早的', publishedAt: new Date(2026, 11, 7, 20, 40).getTime() }),
      ],
    }));

    await harness.panel.open();
    await flush();

    expect(panelEl()).toBeTruthy();
    expect(q('[data-msgc-unread]').textContent).toBe('3 条 · 3 条未读');
    expect(qa('[data-msgc-chip="all"]')[0]?.textContent).toBe('全部 3');
    expect(q('[data-msgc-chip="unread"]').textContent).toBe('未读 3');
    expect(q('[data-msgc-chip="official"]').textContent).toBe('官方 2');
    expect(q('[data-msgc-chip="cloud"]').textContent).toBe('我的云 1');

    const items = qa('[data-msgc-key]');
    expect(items).toHaveLength(3);
    expect(items[0]?.getAttribute('data-msgc-key')).toBe('official:a1');
    expect(items[0]?.querySelector('[data-msgc-source-tag="official"]')?.textContent).toBe('官方');
    expect(items[1]?.querySelector('[data-msgc-source-tag="cloud"]')?.textContent).toBe('我的云');

    expect(panelEl().textContent).toContain('今天');
    expect(panelEl().textContent).toContain('昨天');
    expect(panelEl().textContent).toContain('更早');
  });

  it('三种严重度各有文字徽标、左侧色条与级别配色', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({ id: 'imp1', title: '重要公告', severity: 'important', publishedAt: NOW - 60_000 }),
        client({ id: 'not1', title: '注意公告', severity: 'notice', publishedAt: NOW - 90_000 }),
        client({ id: 'nor1', title: '普通公告', severity: 'normal', publishedAt: NOW - 120_000 }),
      ],
    }));

    await harness.panel.open();
    await flush();

    const cases = [
      { id: 'imp1', severity: 'important', label: '重要', color: '#b91c1c' },
      { id: 'not1', severity: 'notice', label: '注意', color: '#b45309' },
      { id: 'nor1', severity: 'normal', label: '普通', color: '#1d4ed8' },
    ] as const;

    for (const entry of cases) {
      const item = q(`[data-msgc-key="official:${entry.id}"]`);
      expect(item.getAttribute('data-msgc-severity')).toBe(entry.severity);
      expect(item.classList.contains(`jdb-msgc-sev-${entry.severity}`)).toBe(true);
      expect(item.classList.contains('jdb-msgc-itembg')).toBe(true);

      const bar = item.querySelector('.jdb-msgc-itembar');
      expect(bar?.getAttribute('data-msgc-severity-bar')).toBe(entry.severity);

      const badge = item.querySelector(`[data-msgc-severity-badge="${entry.severity}"]`);
      expect(badge?.textContent).toBe(entry.label);
      expect(badge?.classList.contains('jdb-msgc-severitybadge')).toBe(true);
      expect(badge?.classList.contains(`jdb-msgc-severitybadge-${entry.severity}`)).toBe(true);
      expect(badge?.classList.contains('jdb-msgc-severitybadge-muted')).toBe(false);

      expect(MESSAGE_SEVERITY_META[entry.severity].label).toBe(entry.label);
      expect(MESSAGE_SEVERITY_META[entry.severity].color).toBe(entry.color);
      expect(MESSAGE_CENTER_CSS).toContain(`--jdb-msgc-sev-${entry.severity}: ${entry.color}`);
    }
    expect(q('[data-msgc-key="official:imp1"]').classList.contains('jdb-msgc-itemimportant')).toBe(true);
    expect(q('[data-msgc-key="official:not1"]').classList.contains('jdb-msgc-itemimportant')).toBe(false);
  });

  it('作废或过期后色条与徽标降级为灰，且不再铺浅底', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({ id: 'imp-void', severity: 'important', recall: 'void', publishedAt: NOW - 60_000 }),
        client({
          id: 'not-exp',
          severity: 'notice',
          expired: true,
          expiresAt: NOW - 1000,
          publishedAt: NOW - 120_000,
        }),
      ],
    }));

    await harness.panel.open();
    await flush();

    for (const entry of [
      { key: 'official:imp-void', severity: 'important', label: '重要' },
      { key: 'official:not-exp', severity: 'notice', label: '注意' },
    ] as const) {
      const { key, severity, label } = entry;
      const item = q(`[data-msgc-key="${key}"]`);
      expect(item.getAttribute('data-msgc-severity')).toBe(severity);
      expect(item.classList.contains('jdb-msgc-itembg')).toBe(false);
      const bar = item.querySelector('.jdb-msgc-itembar');
      expect(bar?.getAttribute('data-msgc-severity-bar')).toBe(severity);
      const badge = item.querySelector(`[data-msgc-severity-badge="${severity}"]`);
      expect(badge?.textContent).toBe(label);
      expect(badge?.classList.contains(`jdb-msgc-severitybadge-${severity}`)).toBe(true);
      expect(badge?.classList.contains('jdb-msgc-severitybadge-muted')).toBe(true);
    }
    expect(MESSAGE_CENTER_CSS).toContain('.jdb-msgc-severitybadge-muted');
    expect(MESSAGE_CENTER_CSS).toContain('background: var(--border-hover, #cbd5e1)');
  });

  it('未知严重度在展示时回落到普通', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({
          id: 'unknown-sev',
          severity: 'loud' as unknown as ClientMessage['severity'],
          publishedAt: NOW - 60_000,
        }),
      ],
    }));

    await harness.panel.open();
    await flush();

    const item = q('[data-msgc-key="official:unknown-sev"]');
    expect(item.getAttribute('data-msgc-severity')).toBe('normal');
    expect(item.classList.contains('jdb-msgc-sev-normal')).toBe(true);
    expect(item.querySelector('[data-msgc-severity-badge="normal"]')?.textContent).toBe('普通');
    expect(item.querySelector('[data-msgc-severity-badge="loud"]')).toBeNull();
  });

  it('深色主题下切换为更亮的同色系配色', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    harness = createHarness(snapshot({
      messages: [client({ id: 'a1', severity: 'important' })],
    }));

    await harness.panel.open();
    await flush();

    const css = document.getElementById(MESSAGE_CENTER_STYLE_ID)?.textContent ?? '';
    expect(css).toContain('[data-theme="dark"] .jdb-msgc-panel');
    expect(css).toContain('--jdb-msgc-sev-important: #f87171');
    expect(css).toContain('--jdb-msgc-sev-notice: #fbbf24');
    expect(css).toContain('--jdb-msgc-sev-normal: #93c5fd');
  });

  it('点击条目就地展开正文，并标记为已读（未读数减少）', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({
          id: 'a1',
          title: '版本更新',
          body: '第一段内容\n\n第二段内容\n\n第三段内容',
          links: [{ label: '去设置', url: 'https://example.com/settings' }],
        }),
      ],
    }));

    await harness.panel.open();
    await flush();
    expect(q('[data-msgc-unread]').textContent).toBe('1 条 · 1 条未读');

    q<HTMLElement>('[data-msgc-key="official:a1"]').click();
    await flush();

    const detail = q('[data-msgc-detail="official:a1"]');
    expect(detail).toBeTruthy();
    expect(detail.textContent).toContain('第一段内容');
    expect(detail.textContent).toContain('第三段内容');
    expect(detail.querySelector('a')?.getAttribute('href')).toBe('https://example.com/settings');

    expect(harness.deps.markRead).toHaveBeenCalledWith('official:a1');
    expect(q('[data-msgc-unread]').textContent).toBe('1 条 · 0 条未读');
    expect(qa('[data-msgc-dot]')).toHaveLength(0);
    // 展开后底部动作：已读后显示「标记未读」
    expect(detail.querySelector('[data-msgc-action="toggle-read"]')?.textContent).toBe('标记未读');
  });

  it('标记未读把已读项恢复成未读', async () => {
    const message = client({ id: 'a1' });
    harness = createHarness(snapshot({
      messages: [message],
      readKeys: { 'official:a1': NOW - 1000 },
    }));

    await harness.panel.open();
    await flush();
    expect(q('[data-msgc-unread]').textContent).toBe('1 条 · 0 条未读');

    q<HTMLElement>('[data-msgc-key="official:a1"]').click();
    await flush();
    q<HTMLButtonElement>('[data-msgc-action="toggle-read"]').click();
    await flush();

    expect(harness.deps.markUnread).toHaveBeenCalledWith('official:a1');
    expect(q('[data-msgc-unread]').textContent).toBe('1 条 · 1 条未读');
  });

  it('撤回 show：列表保留条目并显示「该消息已作废」，链接禁用', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({
          id: 'r1',
          title: '误发的测试推送',
          recall: 'void',
          links: [{ label: '查看详情', url: 'https://example.com/void' }],
        }),
      ],
    }));

    await harness.panel.open();
    await flush();

    const item = q('[data-msgc-key="official:r1"]');
    expect(item.querySelector('[data-msgc-item-status="void"]')?.textContent).toBe('该消息已作废');
    expect(item.classList.contains('jdb-msgc-itemrecall-void')).toBe(true);

    item.click();
    await flush();
    const link = q<HTMLAnchorElement>('[data-msgc-link]');
    expect(link.getAttribute('aria-disabled')).toBe('true');
    expect(q('.jdb-msgc-linkhint').textContent).toBe('链接已禁用，不可点');
  });

  it('已过期：列表标「已过期」，正文可读、链接禁用', async () => {
    const expiresAt = new Date(2026, 11, 10, 0, 0, 0).getTime();
    harness = createHarness(snapshot({
      messages: [
        client({
          id: 'x1',
          title: '关于维护',
          expired: true,
          expiresAt,
          links: [{ label: '查看进度', url: 'https://example.com/progress' }],
        }),
      ],
    }));

    await harness.panel.open();
    await flush();

    expect(q('[data-msgc-item-status="expired"]').textContent).toBe('已过期');
    q<HTMLElement>('[data-msgc-key="official:x1"]').click();
    await flush();

    expect(q('.jdb-msgc-expirednote').textContent).toBe('此消息已于 12-10 过期');
    expect(q('[data-msgc-detail]').textContent).toContain('正文');
    expect(q<HTMLAnchorElement>('[data-msgc-link]').getAttribute('aria-disabled')).toBe('true');
  });

  it('撤回 keep 只标「可能已过期」', async () => {
    harness = createHarness(snapshot({
      messages: [client({ id: 'k1', recall: 'possibly-expired' })],
    }));

    await harness.panel.open();
    await flush();
    expect(q('[data-msgc-item-status="maybe-expired"]').textContent).toBe('可能已过期');
  });

  it('全部已读清零未读', async () => {
    harness = createHarness(snapshot({
      messages: [client({ id: 'a1' }), client({ id: 'a2' })],
    }));

    await harness.panel.open();
    await flush();
    expect(q('[data-msgc-unread]').textContent).toBe('2 条 · 2 条未读');

    q<HTMLButtonElement>('[data-msgc-action="mark-all"]').click();
    await flush();

    expect(harness.deps.markAllRead).toHaveBeenCalled();
    expect(q('[data-msgc-unread]').textContent).toBe('2 条 · 0 条未读');
  });

  it('删除本地：条目消失并重算未读', async () => {
    harness = createHarness(snapshot({
      messages: [client({ id: 'a1', title: '要删的' }), client({ id: 'a2', title: '留下的' })],
    }));

    await harness.panel.open();
    await flush();
    q<HTMLElement>('[data-msgc-key="official:a1"]').click();
    await flush();
    q<HTMLButtonElement>('[data-msgc-action="delete"]').click();
    await flush();

    expect(harness.deps.deleteLocal).toHaveBeenCalledWith('official:a1');
    expect(qa('[data-msgc-key]').map(item => item.getAttribute('data-msgc-key'))).toEqual(['official:a2']);
    expect(q('[data-msgc-unread]').textContent).toBe('1 条 · 1 条未读');
  });

  it('空态：暂时没有消息', async () => {
    harness = createHarness(snapshot({ messages: [] }));
    await harness.panel.open();
    await flush();

    const state = q('[data-msgc-state="empty"]');
    expect(state.textContent).toContain('暂时没有消息');
    expect(state.textContent).toContain('有新公告时会出现在这里');
    expect(state.querySelector('button')).toBeNull();
  });

  it('全失败：消息没取到 + 重试按钮触发再拉一次', async () => {
    harness = createHarness(snapshot({
      messages: [],
      hasCache: false,
      fetchedAt: 0,
      sourceStatus: { official: 'failed', cloud: 'failed' },
      missingSources: ['official', 'cloud'],
    }));

    await harness.panel.open();
    await flush();

    const state = q('[data-msgc-state="error"]');
    expect(state.textContent).toContain('消息没取到');
    expect(state.textContent).toContain('检查网络后点重试');

    const refreshCallsBefore = (harness.deps.refresh as ReturnType<typeof vi.fn>).mock.calls.length;
    q<HTMLButtonElement>('[data-msgc-state="error"] button').click();
    await flush();
    expect((harness.deps.refresh as ReturnType<typeof vi.fn>).mock.calls.length).toBe(refreshCallsBefore + 1);
  });

  it('部分失败：顶部黄条，列表照旧显示缓存结果', async () => {
    harness = createHarness(snapshot({
      messages: [client({ id: 'a1', title: '缓存里的消息' })],
      sourceStatus: { official: 'failed', cloud: 'ok' },
      staleSources: ['official'],
    }));

    await harness.panel.open();
    await flush();

    const banner = q('[data-msgc-banner="stale"]');
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain('刷新失败，显示的是上次的结果');
    expect(qa('[data-msgc-key]')).toHaveLength(1);
  });

  it('我的云没连上：只给一行淡字，不影响官方消息展示', async () => {
    harness = createHarness(snapshot({
      messages: [client({ id: 'a1', title: '官方照常显示' })],
      sourceStatus: { official: 'ok', cloud: 'failed' },
      missingSources: ['cloud'],
    }));

    await harness.panel.open();
    await flush();

    expect(panelEl().textContent).toContain('我的云没连上');
    expect(panelEl().textContent).toContain('官方照常显示');
    expect(q('[data-msgc-banner="stale"]').hidden).toBe(true);
  });

  it('分类 chip 与搜索过滤列表', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({ id: 'a1', title: '版本更新', source: 'official' }),
        client({ id: 'c1', title: '同步失败', source: 'cloud', body: '同步任务出错' }),
      ],
    }));

    await harness.panel.open();
    await flush();

    q<HTMLButtonElement>('[data-msgc-chip="cloud"]').click();
    await flush();
    expect(qa('[data-msgc-key]').map(item => item.getAttribute('data-msgc-key'))).toEqual(['cloud:c1']);

    q<HTMLButtonElement>('[data-msgc-chip="all"]').click();
    await flush();
    const input = q<HTMLInputElement>('.jdb-msgc-search');
    input.value = '版本';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(qa('[data-msgc-key]').map(item => item.getAttribute('data-msgc-key'))).toEqual(['official:a1']);
  });

  it('键盘：↑↓ 切换、Enter 展开、Esc 关闭', async () => {
    harness = createHarness(snapshot({
      messages: [
        client({ id: 'a1', title: '第一条', publishedAt: NOW - 1000 }),
        client({ id: 'a2', title: '第二条', publishedAt: NOW - 2000 }),
      ],
    }));

    await harness.panel.open();
    await flush();

    const items = qa('[data-msgc-key]');
    items[0]?.focus();
    items[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(qa('[data-msgc-key]')[1]);

    qa('[data-msgc-key]')[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(harness.panel.isExpanded('official:a2')).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(harness.panel.isOpen()).toBe(false);
    expect(panelEl).toBeTruthy();
    expect(document.querySelector<HTMLElement>('#jdb-msgc-overlay')?.hidden).toBe(true);
  });

  it('刷新失败（refresh 抛错）不把面板卡死', async () => {
    harness = createHarness(snapshot({ messages: [client({ id: 'a1' })] }), {
      refresh: vi.fn(async () => {
        throw new Error('storage broken');
      }),
    });

    await harness.panel.open();
    await flush();

    expect(qa('[data-msgc-key]')).toHaveLength(1);
  });

  it('面板最大高度按实际位置扣，底栏不会掉出视口', async () => {
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { value: 560, configurable: true, writable: true });
    const anchor = document.createElement('button');
    anchor.getBoundingClientRect = () => ({
      x: 424, y: 60, top: 60, left: 424, right: 460, bottom: 100, width: 36, height: 40,
      toJSON: () => ({}),
    }) as DOMRect;
    document.body.appendChild(anchor);
    const fixed = snapshot({ messages: [client({ id: 'a1' })] });
    const panel = createMessageCenterPanel({
      anchor,
      deps: {
        loadSnapshot: async () => fixed,
        refresh: async () => fixed,
      },
    });
    try {
      await panel.open();
      await flush();

      const element = panelEl();
      // 铃铛下沿 100 + 8 = 108；可用高度 = 560 - 108 - 16 = 436
      expect(Number.parseFloat(element.style.top)).toBe(108);
      expect(Number.parseFloat(element.style.maxHeight)).toBe(436);
      expect(Number.parseFloat(element.style.top) + Number.parseFloat(element.style.maxHeight)).toBeLessThanOrEqual(560 - 16);
    } finally {
      panel.destroy();
      Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true, writable: true });
    }
  });

  it('快捷删除：列表行右侧删除按钮可一键删本地消息，不展开、不标记已读', async () => {
    harness = createHarness(snapshot({
      messages: [client({ id: 'a1', title: '要快捷删除的' }), client({ id: 'a2', title: '留下的' })],
    }));

    await harness.panel.open();
    await flush();
    const item = q<HTMLElement>('[data-msgc-key="official:a1"]');
    const quickDelete = item.querySelector<HTMLButtonElement>('[data-msgc-focus="quick-delete:official:a1"]');
    expect(quickDelete).not.toBeNull();
    expect(quickDelete?.getAttribute('aria-label')).toBe('删除本地消息');

    quickDelete?.click();
    await flush();

    expect(harness.deps.deleteLocal).toHaveBeenCalledWith('official:a1');
    expect(harness.deps.markRead).not.toHaveBeenCalled();
    expect(qa('[data-msgc-key]').map(node => node.getAttribute('data-msgc-key'))).toEqual(['official:a2']);
    expect(q('[data-msgc-unread]').textContent).toBe('1 条 · 1 条未读');
    expect(harness.panel.isExpanded('official:a1')).toBe(false);
  });
});
