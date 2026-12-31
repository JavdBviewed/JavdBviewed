/**
 * @file listBulkStatusMode.test.ts
 * @description 批量状态模式（F4）DOM 行为测试：进入/退出、勾选与计数、批量写入、复制番号、附加动作注入、门控与释放。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionSettings } from '../../apps/extension/src/types';
import { createBulkStatusModeMount } from '../../apps/extension/src/features/listEnhancement/bulkStatusMode';
import { STATE } from '../../apps/extension/src/features/contentState';

function buildList(codes: string[]): { list: HTMLElement; cards: HTMLElement[] } {
  const list = document.createElement('div');
  list.id = 'waterfall';
  const cards = codes.map(code => {
    const card = document.createElement('div');
    card.className = 'item';
    const link = document.createElement('a');
    link.href = `/v/${code}`;
    const info = document.createElement('div');
    info.className = 'photo-info';
    const date = document.createElement('date');
    date.textContent = code;
    info.appendChild(date);
    card.appendChild(link);
    card.appendChild(info);
    list.appendChild(card);
    return card;
  });
  document.body.appendChild(list);
  return { list, cards };
}

function buildToolbar(): HTMLElement {
  const toolbar = document.createElement('div');
  toolbar.className = 'x-javbus-sort-row';
  document.body.appendChild(toolbar);
  return toolbar;
}

function barButton(bar: HTMLElement | null, name: string): HTMLElement | null {
  return bar?.querySelector<HTMLElement>(`[data-bulk-action="${name}"]`) ?? null;
}

describe('批量状态模式（F4）', () => {
  beforeEach(() => {
    document.body.textContent = '';
    STATE.records = {};
    STATE.recordSummaries = {};
    STATE.settings = null;
  });

  it('进入选择模式：工具条出现红底按钮，底部动作条含内置动作', () => {
    const { list } = buildList(['SSIS-001', 'SSIS-002']);
    const toolbar = buildToolbar();
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar });
    mount.enter();

    expect(list.classList.contains('jdb-bulk-mode')).toBe(true);
    const toggle = toolbar.querySelector<HTMLElement>('.jdb-bulk-mode-toggle');
    expect(toggle?.textContent).toBe('选择模式');
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');

    const bar = document.querySelector<HTMLElement>('.jdb-bulk-action-bar');
    expect(bar).not.toBeNull();
    // 未注入 addToCollection 时「加清单」不出现；取消固定末位
    const names = Array.from(bar?.querySelectorAll<HTMLElement>('[data-bulk-action]') ?? [])
      .map(button => button.dataset.bulkAction);
    expect(names).toEqual(['viewed', 'want', 'copy', 'cancel']);
    mount.dispose();
  });

  it('勾选卡红描边标记并更新「已选 n」，再点取消勾选', () => {
    const { list, cards } = buildList(['SSIS-001', 'SSIS-002']);
    const toolbar = buildToolbar();
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar });
    mount.enter();
    const counter = toolbar.querySelector<HTMLElement>('.jdb-bulk-count');
    expect(counter?.hidden).toBe(false);
    expect(counter?.textContent).toBe('已选 0');

    cards[0].click();
    expect(cards[0].getAttribute('data-jdb-bulk-selected')).toBe('1');
    expect(mount.getSelected()).toEqual(['SSIS-001']);
    expect(counter?.textContent).toBe('已选 1');

    cards[0].click();
    expect(cards[0].hasAttribute('data-jdb-bulk-selected')).toBe(false);
    expect(mount.getSelected()).toEqual([]);
    expect(counter?.textContent).toBe('已选 0');
    mount.dispose();
  });

  it('看过：批量写入状态并同步卡片快捷按钮，走 DB:VIEWED_PUT', async () => {
    const { list, cards } = buildList(['SSIS-001', 'SSIS-002']);
    const toolbar = buildToolbar();
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar });
    // 卡上预置状态快捷按钮，验证写入后的激活态同步
    const quick = document.createElement('button');
    quick.className = 'jdb-list-status-action';
    quick.dataset.status = 'viewed';
    cards[0].querySelector('a')?.appendChild(quick);

    mount.enter();
    cards[0].click();
    cards[1].click();
    barButton(mount.getActionBar(), 'viewed')?.click();

    await vi.waitFor(() => {
      expect(STATE.records['SSIS-001']?.status).toBe('viewed');
      expect(STATE.records['SSIS-002']?.status).toBe('viewed');
    });
    expect(quick.classList.contains('is-active')).toBe(true);

    const putCalls = vi.mocked(chrome.runtime.sendMessage).mock.calls
      .filter(([message]) => (message as { type?: string }).type === 'DB:VIEWED_PUT');
    expect(putCalls.length).toBe(2);
    expect((putCalls[0][0] as { payload: { record: { id: string; status: string } } }).payload.record)
      .toMatchObject({ id: 'SSIS-001', status: 'viewed' });

    // 成功提示
    expect(document.querySelector('#javdb-ext-toast-container')?.textContent).toContain('已将 2 部标记为已观看');
    mount.dispose();
  });

  it('回收站跳过：写入返回 skipped 时给出提示且不写缓存', async () => {
    const { list, cards } = buildList(['SSIS-001']);
    const toolbar = buildToolbar();
    const sendMessage = vi.mocked(chrome.runtime.sendMessage);
    sendMessage.mockImplementation(((_message: unknown, callback?: (response: { success: boolean; skipped?: boolean }) => void) => {
      callback?.({ success: true, skipped: true });
    }) as typeof chrome.runtime.sendMessage);
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar });
    mount.enter();
    cards[0].click();
    barButton(mount.getActionBar(), 'viewed')?.click();

    await vi.waitFor(() => {
      expect(document.querySelector('#javdb-ext-toast-container')?.textContent).toContain('在回收站中');
    });
    expect(STATE.records['SSIS-001']).toBeUndefined();
    mount.dispose();
  });

  it('复制番号：按点击顺序换行拼接', async () => {
    const { list, cards } = buildList(['SSIS-001', 'SSIS-002', 'FC2-PPV-1234567']);
    const toolbar = buildToolbar();
    const copySpy = vi.fn().mockResolvedValue(true);
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar, copyText: copySpy });
    mount.enter();
    cards[0].click();
    cards[2].click();
    barButton(mount.getActionBar(), 'copy')?.click();

    await vi.waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith('SSIS-001\nFC2-PPV-1234567');
    });
    expect(document.querySelector('#javdb-ext-toast-container')?.textContent).toContain('已复制 2 个番号');
    mount.dispose();
  });

  it('加清单：注入回调时出现按钮，点击回传选中番号', async () => {
    const { list, cards } = buildList(['SSIS-001', 'SSIS-002']);
    const toolbar = buildToolbar();
    const added: string[][] = [];
    const mount = createBulkStatusModeMount({
      listRoot: list,
      toolbarHost: toolbar,
      addToCollection: (ids: string[]) => { added.push(ids); },
    });
    mount.enter();
    const bar = mount.getActionBar();
    expect(barButton(bar, 'collection')).not.toBeNull();
    cards[0].click();
    cards[1].click();
    barButton(bar, 'collection')?.click();

    await vi.waitFor(() => {
      expect(added[0]).toEqual(['SSIS-001', 'SSIS-002']);
    });
    expect(document.querySelector('#javdb-ext-toast-container')?.textContent).toContain('已加入清单');
    mount.dispose();
  });

  it('取消：退出模式、移除动作条、恢复单卡布局', () => {
    const { list, cards } = buildList(['SSIS-001']);
    const toolbar = buildToolbar();
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar });
    mount.enter();
    cards[0].click();
    expect(list.classList.contains('jdb-bulk-mode')).toBe(true);

    barButton(mount.getActionBar(), 'cancel')?.click();
    expect(mount.isActive()).toBe(false);
    expect(list.classList.contains('jdb-bulk-mode')).toBe(false);
    expect(document.querySelector('.jdb-bulk-action-bar')).toBeNull();
    expect(cards[0].hasAttribute('data-jdb-bulk-selected')).toBe(false);
    expect(toolbar.querySelector<HTMLElement>('.jdb-bulk-mode-toggle')?.getAttribute('aria-pressed')).toBe('false');
    mount.dispose();
  });

  it('附加动作注入：动态标签随选择变化，点击收到选中番号', () => {
    const { list, cards } = buildList(['SSIS-001', 'SSIS-002']);
    const toolbar = buildToolbar();
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar });
    const seen: string[][] = [];
    mount.addExtraAction({
      id: 'test-extra',
      label: (codes: string[]) => `提取 ${codes.length}`,
      onClick: ({ codes }) => { seen.push(codes); },
    });
    mount.enter();

    const bar = mount.getActionBar();
    const names = Array.from(bar?.querySelectorAll<HTMLElement>('[data-bulk-action]') ?? [])
      .map(button => button.dataset.bulkAction);
    expect(names).toEqual(['viewed', 'want', 'copy', 'test-extra', 'cancel']);

    cards[0].click();
    cards[1].click();
    const extraButton = barButton(bar, 'test-extra');
    expect(extraButton?.textContent).toBe('提取 2');
    extraButton?.click();
    expect(seen[0]).toEqual(['SSIS-001', 'SSIS-002']);

    cards[1].click();
    expect(extraButton?.textContent).toBe('提取 1');
    mount.dispose();
  });

  it('主开关关闭时不渲染入口按钮，进入无效', () => {
    const { list } = buildList(['SSIS-001']);
    const toolbar = buildToolbar();
    STATE.settings = { userExperience: { enableListEnhancement: false } } as ExtensionSettings;
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar });
    mount.enter();

    expect(toolbar.querySelector('.jdb-bulk-mode-toggle')).toBeNull();
    expect(mount.isActive()).toBe(false);
    expect(document.querySelector('.jdb-bulk-action-bar')).toBeNull();
    mount.dispose();
  });

  it('dispose 移除工具条按钮与动作条', () => {
    const { list } = buildList(['SSIS-001']);
    const toolbar = buildToolbar();
    const mount = createBulkStatusModeMount({ listRoot: list, toolbarHost: toolbar });
    mount.enter();
    expect(document.querySelector('.jdb-bulk-action-bar')).not.toBeNull();

    mount.dispose();
    expect(toolbar.querySelector('.jdb-bulk-mode-toggle')).toBeNull();
    expect(document.querySelector('.jdb-bulk-action-bar')).toBeNull();
    expect(mount.isActive()).toBe(false);
  });
});