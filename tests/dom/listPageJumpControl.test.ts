/**
 * @file listPageJumpControl.test.ts
 * @description 跳页控件（F5）测试：页码解析纯函数、越界钳制、仅数字输入、挂载位置与销毁。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildPageJumpUrl,
  createPageJumpControlMount,
  extractPageNumberFromHref,
  readCurrentPageNumber,
} from '../../apps/extension/src/features/listEnhancement/pageJumpControl';

function buildPagination(pages: string[]): HTMLElement {
  const pagination = document.createElement('ul');
  pagination.className = 'pagination';
  for (const page of pages) {
    const li = document.createElement('li');
    const anchor = document.createElement('a');
    anchor.href = `/page/${page}`;
    anchor.textContent = page;
    li.appendChild(anchor);
    pagination.appendChild(li);
  }
  document.body.appendChild(pagination);
  return pagination;
}

describe('跳页控件（F5）', () => {
  beforeEach(() => {
    document.body.textContent = '';
  });

  it('extractPageNumberFromHref 支持 /page/N、?page=N 与末段数字路径', () => {
    expect(extractPageNumberFromHref('/page/2')).toBe(2);
    expect(extractPageNumberFromHref('https://www.javbus.com/page/12')).toBe(12);
    expect(extractPageNumberFromHref('/search/x?page=3')).toBe(3);
    expect(extractPageNumberFromHref('/midi/2')).toBe(2);
    expect(extractPageNumberFromHref('#')).toBeNull();
    expect(extractPageNumberFromHref('javascript:void(0)')).toBeNull();
    expect(extractPageNumberFromHref('/search/FC2')).toBeNull();
  });

  it('readCurrentPageNumber 读取当前页码，缺省为 1', () => {
    expect(readCurrentPageNumber('https://www.javbus.com/page/3')).toBe(3);
    expect(readCurrentPageNumber('https://www.javbus.com/?page=5')).toBe(5);
    expect(readCurrentPageNumber('https://www.javbus.com/')).toBe(1);
    expect(readCurrentPageNumber('not-a-url')).toBe(1);
  });

  it('buildPageJumpUrl 优先替换带编号链接的尾部页码', () => {
    expect(buildPageJumpUrl('https://www.javbus.com/page/1', ['/page/2', '/page/3'], 2))
      .toBe('https://www.javbus.com/page/2');
    expect(buildPageJumpUrl('https://www.javbus.com/', ['/page/2'], 2))
      .toBe('https://www.javbus.com/page/2');
    expect(buildPageJumpUrl('https://www.javbus.com/?page=1', [], 4))
      .toBe('https://www.javbus.com/?page=4');
    expect(buildPageJumpUrl('https://www.javbus.com/', [], 2))
      .toBe('https://www.javbus.com/page/2');
  });

  it('挂载在原生分页之后，下一页按钮发起正确导航', () => {
    const pagination = buildPagination(['2', '3', '4']);
    const navigated: string[] = [];
    const mount = createPageJumpControlMount({
      pagination,
      getUrl: () => 'https://www.javbus.com/page/1',
      navigate: (url: string) => { navigated.push(url); },
    });
    mount.mount();

    const row = document.querySelector<HTMLElement>('.jdb-page-jump-row');
    expect(row).not.toBeNull();
    expect(pagination.nextElementSibling).toBe(row);

    row?.querySelector<HTMLElement>('.jdb-page-jump-next')?.click();
    expect(navigated).toEqual(['https://www.javbus.com/page/2']);
    mount.destroy();
  });

  it('输入仅数字，越界钳到末页并短暂提示', () => {
    buildPagination(['2', '3', '4']);
    const navigated: string[] = [];
    const notes: string[] = [];
    let currentUrl = 'https://www.javbus.com/page/1';
    const mount = createPageJumpControlMount({
      getUrl: () => currentUrl,
      navigate: (url: string) => { navigated.push(url); },
      notify: (message: string) => { notes.push(message); },
    });
    mount.mount();
    const row = document.querySelector<HTMLElement>('.jdb-page-jump-row');
    const input = row?.querySelector<HTMLInputElement>('.jdb-page-jump-input');
    expect(input).not.toBeNull();

    // 仅数字：非数字字符输入即被过滤
    if (input) {
      input.value = 'a1b2';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(input.value).toBe('12');
    }

    // 越界钳制：9 → 末页 4，提示后导航
    if (input) {
      input.value = '9';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    expect(navigated.at(-1)).toBe('https://www.javbus.com/page/4');
    expect(notes).toContain('页码超出范围，已跳到最后一页（4）');

    // 已在末页时再越界：只提示不导航
    currentUrl = 'https://www.javbus.com/page/4';
    navigated.length = 0;
    if (input) {
      input.value = '10';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    expect(navigated).toEqual([]);
    expect(notes.length).toBe(2);
    mount.destroy();
  });

  it('第一页点上一页只提示不导航', () => {
    buildPagination(['2', '3']);
    const navigated: string[] = [];
    const notes: string[] = [];
    const mount = createPageJumpControlMount({
      getUrl: () => 'https://www.javbus.com/page/1',
      navigate: (url: string) => { navigated.push(url); },
      notify: (message: string) => { notes.push(message); },
    });
    mount.mount();
    document.querySelector<HTMLElement>('.jdb-page-jump-prev')?.click();
    expect(navigated).toEqual([]);
    expect(notes).toContain('已是第一页');
    mount.destroy();
  });

  it('无原生分页时落到列表根之后；destroy 移除控件', () => {
    const list = document.createElement('div');
    list.id = 'waterfall';
    document.body.appendChild(list);
    const mount = createPageJumpControlMount({
      listRoot: list,
      getUrl: () => 'https://www.javbus.com/page/1',
    });
    mount.mount();
    expect(list.nextElementSibling?.classList.contains('jdb-page-jump-row')).toBe(true);

    mount.destroy();
    expect(document.querySelector('.jdb-page-jump-row')).toBeNull();
    expect(mount.getControl()).toBeNull();
  });
});