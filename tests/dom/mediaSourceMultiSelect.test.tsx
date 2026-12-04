/**
 * @file mediaSourceMultiSelect.test.tsx
 * @description 媒体库「来源」多选控件的渲染与交互：展开面板、勾选、全选/清空、点外面收起、按钮文案联动
 * @module tests/dom
 */
import { act, createElement, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 仓库既有 React 用例同款：显式声明当前环境支持 act，避免卸载/更新告警。
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import {
  MediaSourceFilter,
} from '../../apps/extension/src/apps/dashboard/pages/media/MediaSourceFilter';
import type {
  MediaSourceChannel,
  MediaSourceSelection,
} from '../../apps/extension/src/apps/dashboard/pages/media/mediaBrowseModel';

/** 现场同款三条登记来源（地址编码后的 id 与页面一致）。 */
const channels: MediaSourceChannel[] = [
  {
    id: 'server:emby:http%3A%2F%2F192.0.2.8%3A18096',
    label: 'Emby · Emby-home',
    source: 'emby',
    serverUrl: 'http://192.0.2.8:18096',
  },
  {
    id: 'server:emby:http%3A%2F%2F192.0.2.8%3A38096',
    label: 'Emby · Emby-134',
    source: 'emby',
    serverUrl: 'http://192.0.2.8:38096',
  },
  { id: '115', label: '115 片库', source: '115' },
];

/** 受控外壳：勾选结果回传到测试里，同时落到组件自己的状态，让按钮文案真的跟着变。 */
function Harness(props: {
  onChange: (next: MediaSourceSelection) => void;
  initial?: MediaSourceSelection;
  channels?: MediaSourceChannel[];
}): ReactElement {
  const [selection, setSelection] = useState<MediaSourceSelection>(props.initial ?? []);
  return createElement(MediaSourceFilter, {
    channels: props.channels ?? channels,
    selection,
    onSelectionChange: (next) => {
      props.onChange(next);
      setSelection(next);
    },
  });
}

let host: HTMLDivElement;
let root: Root;
let onChange: ReturnType<typeof vi.fn>;

function trigger(): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('.ml-source-trigger');
  if (!button) throw new Error('来源按钮未渲染');
  return button;
}

/** 属性值里带 % 与 : 选择器转义，直接遍历比对更稳。 */
function optionInput(id: string): HTMLInputElement | null {
  const inputs = Array.from(
    host.querySelectorAll<HTMLInputElement>('[data-media-source-option]'),
  );
  return inputs.find((input) => input.getAttribute('data-media-source-option') === id) ?? null;
}

function optionIds(): string[] {
  return Array.from(host.querySelectorAll<HTMLInputElement>('[data-media-source-option]'))
    .map((input) => input.getAttribute('data-media-source-option') || '');
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

async function toggle(input: HTMLInputElement): Promise<void> {
  // React 的 onChange 在勾选框上由原生 click 驱动，直接 click() 才是用户真实路径。
  await act(async () => {
    input.click();
  });
}

function panel(): HTMLElement | null {
  return host.querySelector<HTMLElement>('.ml-source-panel');
}

function headMeta(): string {
  return panel()?.querySelector('.ml-source-panel-meta')?.textContent ?? '';
}

beforeEach(() => {
  onChange = vi.fn();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

describe('媒体库来源多选控件', () => {
  it('默认收起，未勾选时按钮显示「全部来源」', () => {
    act(() => {
      root.render(createElement(Harness, { onChange }));
    });

    expect(panel()).toBeNull();
    expect(trigger().textContent).toBe('全部来源');
    expect(trigger().getAttribute('data-media-filter')).toBe('all');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  it('点按钮展开面板，逐项列出全部来源与已登记来源', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange }));
    });
    await click(trigger());

    expect(panel()).not.toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(optionIds()).toEqual(['all', ...channels.map((channel) => channel.id)]);
    expect(panel()?.textContent).toContain('全部来源');
    expect(panel()?.textContent).toContain('Emby · Emby-home');
    expect(panel()?.textContent).toContain('Emby · Emby-134');
    expect(panel()?.textContent).toContain('115 片库');
    // 未筛选：只有「全部来源」这一项是勾着的，面板顶部写「未筛选」。
    expect(optionInput('all')?.checked).toBe(true);
    expect(optionInput('115')?.checked).toBe(false);
    expect(headMeta()).toBe('未筛选');
    // 勾选标记在 input 自己身上，不在行元素上：外部选择器必须写 input[data-media-source-option=…]
    for (const id of optionIds()) {
      const input = optionInput(id);
      expect(input?.getAttribute('data-media-source-option')).toBe(id);
      expect(input?.parentElement?.getAttribute('data-media-source-option')).toBeNull();
    }
  });

  it('勾两个来源后按钮改成「某某 等 2 个来源」，回传按登记顺序', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange }));
    });
    await click(trigger());
    await toggle(optionInput('115') as HTMLInputElement);
    await toggle(optionInput(channels[0].id) as HTMLInputElement);

    expect(onChange).toHaveBeenLastCalledWith([channels[0].id, '115']);
    expect(trigger().textContent).toBe('Emby · Emby-home 等 2 个来源');
    expect(trigger().getAttribute('data-media-filter')).toBe(`${channels[0].id}+115`);
    expect(headMeta()).toBe('已选 2 / 3');
  });

  it('只勾一个来源时按钮直接显示那个来源名', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange }));
    });
    await click(trigger());
    await toggle(optionInput(channels[1].id) as HTMLInputElement);

    expect(onChange).toHaveBeenLastCalledWith([channels[1].id]);
    expect(trigger().textContent).toBe('Emby · Emby-134');
  });

  it('点全选把每条都勾上：按钮回到「全部来源」，面板仍显示逐个勾选状态', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange, initial: [channels[0].id] }));
    });
    await click(trigger());
    const selectAll = Array.from(panel()?.querySelectorAll('button') ?? [])
      .find((button) => button.textContent === '全选');
    expect(selectAll).toBeDefined();
    await click(selectAll as HTMLButtonElement);

    expect(onChange).toHaveBeenLastCalledWith(channels.map((channel) => channel.id));
    expect(trigger().textContent).toBe('全部来源');
    expect(headMeta()).toBe('已选 3 / 3');
    expect(optionInput('all')?.checked).toBe(false);
    for (const channel of channels) {
      expect(optionInput(channel.id)?.checked).toBe(true);
    }
  });

  it('点清空回到未筛选', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange, initial: [channels[0].id, '115'] }));
    });
    await click(trigger());
    const clear = Array.from(panel()?.querySelectorAll('button') ?? [])
      .find((button) => button.textContent === '清空');
    expect(clear).toBeDefined();
    await click(clear as HTMLButtonElement);

    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(trigger().textContent).toBe('全部来源');
    expect(headMeta()).toBe('未筛选');
    expect(optionInput('all')?.checked).toBe(true);
  });

  it('点面板里的「全部来源」等于取消筛选，勾满后再点它也会退回未筛选', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange, initial: channels.map((c) => c.id) }));
    });
    await click(trigger());
    expect(optionInput('all')?.checked).toBe(false);

    await toggle(optionInput('all') as HTMLInputElement);
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(headMeta()).toBe('未筛选');
  });

  it('点面板外面收起，勾选结果保留', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange, initial: ['115'] }));
    });
    await click(trigger());
    expect(panel()).not.toBeNull();

    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(panel()).toBeNull();
    expect(trigger().getAttribute('data-media-source-open')).toBe('0');
    expect(trigger().textContent).toBe('115 片库');
  });

  it('按钮上的按下不会被「点外面」吃掉，再点一次收起面板', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange }));
    });
    // 真实点击顺序是 pointerdown 紧跟 click；两次都落在按钮上时必须正常展开。
    await act(async () => {
      trigger().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    await click(trigger());
    expect(panel()).not.toBeNull();

    await act(async () => {
      trigger().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    await click(trigger());
    expect(panel()).toBeNull();
  });

  it('点面板内部不会收起，勾完仍在面板里继续挑', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange }));
    });
    await click(trigger());
    const option = optionInput('115') as HTMLInputElement;
    await act(async () => {
      option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    await toggle(option);

    expect(panel()).not.toBeNull();
    expect(optionInput('115')?.checked).toBe(true);
    expect(trigger().textContent).toBe('115 片库');
  });

  it('按 Esc 收起面板', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange }));
    });
    await click(trigger());
    expect(panel()).not.toBeNull();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(panel()).toBeNull();
  });

  it('还没有登记来源时面板给出可行动的提示，只留「全部来源」一项', async () => {
    act(() => {
      root.render(createElement(Harness, { onChange, channels: [] }));
    });
    await click(trigger());

    expect(optionIds()).toEqual(['all']);
    expect(panel()?.textContent).toContain('还没有可筛选的来源');
    expect(trigger().textContent).toBe('全部来源');
  });
});
