/**
 * @file javbusTagRowHighlight.test.ts
 * @description JavBus 列表类别标签行增强（F2）DOM 行为：描边小标签基态与悬停加深规则、
 *              选中红底白字（sessionStorage 记忆、跨卡同文本一致）、溢出收起与「更多 ▾」弹层
 *              （按触发控件左对齐下弹、弹层克隆切换选中、外部点击关闭）、行内单行不撑高、
 *              新种标记保留填色类、开关关闭与 dispose 全撤。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTagRowHighlightMount } from '../../apps/extension/src/features/listEnhancement/tagRowHighlight';

const TAG_TEXTS = ['高清', '中字', '有碼', '無碼', '歐美', '今日新種'];
const STYLE_ID = 'x-javbus-tag-row-style';
const TAG_CLASS = 'x-javbus-cat-tag';
const HIDDEN_CLASS = 'x-javbus-tag-hidden';
const SELECTED_CLASS = 'is-x-javbus-tag-selected';
const MORE_CLASS = 'x-javbus-tag-more';
const POP_CLASS = 'x-javbus-tag-pop';
const FRESH_CLASS = 'x-javbus-tag-fresh';

function buildCard(): HTMLElement {
  const item = document.createElement('div');
  item.className = 'item';
  const box = document.createElement('a');
  box.className = 'movie-box';
  box.href = '/ABC-001';
  const frame = document.createElement('div');
  frame.className = 'photo-frame';
  const img = document.createElement('img');
  img.src = 'https://example.invalid/cover.jpg';
  frame.appendChild(img);
  const info = document.createElement('div');
  info.className = 'photo-info';
  const span = document.createElement('span');
  span.appendChild(document.createTextNode('ABC-001 Sample Title'));
  span.appendChild(document.createElement('br'));
  const row = document.createElement('div');
  row.className = 'item-tag';
  for (const text of TAG_TEXTS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.textContent = text;
    row.appendChild(chip);
  }
  span.appendChild(row);
  info.appendChild(span);
  box.appendChild(frame);
  box.appendChild(info);
  item.appendChild(box);
  return item;
}

function chips(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`.photo-info .item-tag > .${TAG_CLASS}`));
}

const chipByText = (text: string): HTMLElement | undefined =>
  chips().find(chip => chip.textContent?.trim() === text);

beforeEach(() => {
  window.sessionStorage.clear();
  document.body.innerHTML = '';
  const waterfall = document.createElement('div');
  waterfall.id = 'waterfall';
  waterfall.appendChild(buildCard());
  document.body.appendChild(waterfall);
});

afterEach(() => {
  document.body.replaceChildren();
  document.getElementById(STYLE_ID)?.remove();
});

describe('JavBus 列表类别标签行增强（F2）', () => {
  it('标签取描边小标签基态：白底 1px 描边小圆角，悬停加深描边', () => {
    const mount = createTagRowHighlightMount({ isEnabled: () => true });
    mount.update();
    const style = document.getElementById(STYLE_ID);
    expect(style).not.toBeNull();
    const css = style?.textContent ?? '';
    expect(css).toContain('border: 1px solid var(--x-javbus-red, #CC0000)');
    expect(css).toContain('border-radius: 4px');
    expect(css).toContain('background: #fff');
    expect(css).toContain(':hover { border-color: #990000');
    const chip = chipByText('高清');
    expect(chip?.classList.contains(TAG_CLASS)).toBe(true);
    expect(getComputedStyle(chip ?? document.body).lineHeight).toBe('18px');
    expect(getComputedStyle(chip ?? document.body).height).toBe('18px');
    mount.dispose();
  });

  it('选中标签红底白字并按文本存 sessionStorage，再点取消', () => {
    const mount = createTagRowHighlightMount({ isEnabled: () => true });
    mount.update();
    const css = document.getElementById(STYLE_ID)?.textContent ?? '';
    expect(css).toContain(`.${SELECTED_CLASS} {`);
    expect(css).toContain('background: var(--x-javbus-red, #CC0000); border-color: var(--x-javbus-red, #CC0000); color: #fff;');
    const chip = chipByText('高清');
    if (!chip) throw new Error('Missing chip 高清');
    chip.click();
    expect(chip.classList.contains(SELECTED_CLASS)).toBe(true);
    expect(window.sessionStorage.getItem('x-javbus-tag-selected')).toContain('高清');
    chip.click();
    expect(chip.classList.contains(SELECTED_CLASS)).toBe(false);
    expect(window.sessionStorage.getItem('x-javbus-tag-selected')).toBe('[]');
    mount.dispose();
  });

  it('溢出标签收起为「更多 ▾」，弹层按触发控件左对齐下弹并可切换选中', () => {
    const mount = createTagRowHighlightMount({ isEnabled: () => true });
    mount.update();
    const hidden = chips().filter(chip => chip.classList.contains(HIDDEN_CLASS));
    expect(hidden.map(chip => chip.textContent?.trim())).toEqual(['無碼', '歐美', '今日新種']);
    const more = document.querySelector<HTMLElement>(`.${MORE_CLASS}`);
    expect(more?.textContent).toBe('更多 ▾');
    if (!more) throw new Error('Missing more trigger');
    more.getBoundingClientRect = () => ({ left: 40, top: 100, bottom: 120, right: 96, width: 56, height: 20, x: 40, y: 100, toJSON: () => ({}) }) as DOMRect;
    more.click();
    const pop = document.querySelector<HTMLElement>(`.${POP_CLASS}`);
    expect(pop).not.toBeNull();
    expect(pop?.style.left).toBe('40px');
    expect(pop?.style.top).toBe('124px');
    const clones = Array.from(pop?.querySelectorAll('button') ?? []);
    expect(clones.map(button => button.textContent?.trim())).toEqual(['無碼', '歐美', '今日新種']);
    clones[0]?.click();
    expect(chipByText('無碼')?.classList.contains(SELECTED_CLASS)).toBe(true);
    expect(clones[0]?.classList.contains(SELECTED_CLASS)).toBe(true);
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.querySelector<HTMLElement>(`.${POP_CLASS}`)).toBeNull();
    mount.dispose();
  });

  it('标签行单行不换行、标签固定 18px 高，不撑高卡片', () => {
    const mount = createTagRowHighlightMount({ isEnabled: () => true });
    mount.update();
    const row = document.querySelector<HTMLElement>('.photo-info .item-tag');
    if (!row) throw new Error('Missing tag row');
    expect(getComputedStyle(row).flexWrap).toBe('nowrap');
    const chip = chipByText('高清');
    expect(getComputedStyle(chip ?? document.body).height).toBe('18px');
    const css = document.getElementById(STYLE_ID)?.textContent ?? '';
    expect(css).toContain('flex-wrap: nowrap');
    mount.dispose();
  });

  it('新种标记不参与描边基态改写，保留填色类', () => {
    const mount = createTagRowHighlightMount({ isEnabled: () => true });
    mount.update();
    const fresh = chipByText('今日新種');
    expect(fresh?.classList.contains(FRESH_CLASS)).toBe(true);
    const css = document.getElementById(STYLE_ID)?.textContent ?? '';
    expect(css).toContain(':not(.x-javbus-tag-fresh)');
    mount.dispose();
  });

  it('开关关闭不注入样式与触发器', () => {
    const mount = createTagRowHighlightMount({ isEnabled: () => false });
    mount.update();
    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(chips()).toHaveLength(0);
    mount.dispose();
  });

  it('dispose 撤除样式、触发器与弹层，之后点击不再切换选中', () => {
    const mount = createTagRowHighlightMount({ isEnabled: () => true });
    mount.update();
    const more = document.querySelector<HTMLElement>(`.${MORE_CLASS}`);
    if (!more) throw new Error('Missing more trigger');
    more.getBoundingClientRect = () => ({ left: 40, top: 100, bottom: 120, right: 96, width: 56, height: 20, x: 40, y: 100, toJSON: () => ({}) }) as DOMRect;
    more.click();
    expect(document.querySelector<HTMLElement>(`.${POP_CLASS}`)).not.toBeNull();
    mount.dispose();
    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(document.querySelector<HTMLElement>(`.${MORE_CLASS}`)).toBeNull();
    expect(document.querySelector<HTMLElement>(`.${POP_CLASS}`)).toBeNull();
    const chip = chipByText('高清');
    if (!chip) throw new Error('Missing chip 高清');
    chip.click();
    expect(chip.classList.contains(SELECTED_CLASS)).toBe(false);
  });
});