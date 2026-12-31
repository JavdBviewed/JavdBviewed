/**
 * @file coverHost.test.ts
 * @description 封面挂载宿主归一：替换元素（img）封面外包定位容器，普通封面原样返回，重复调用幂等。
 *              AVMOO 封面是 img.poster 本身，绝对定位覆盖物（播放入口/水印/源数徽章）在替换元素上不产生布局盒，
 *              本用例钉住「挂覆盖物前先归一宿主」的契约。
 * @module tests/dom
 */
import { describe, expect, it } from 'vitest';
import { COVER_HOST_CLASS, ensureCoverHost } from '../../apps/extension/src/utils/coverHost';

function makeCard(): HTMLElement {
  const card = document.createElement('a');
  card.className = 'movie-card';
  const img = document.createElement('img');
  img.className = 'poster';
  card.appendChild(img);
  document.body.appendChild(card);
  return card;
}

describe('ensureCoverHost 封面挂载宿主归一', () => {
  it('IMG 封面外包定位容器，img 移入容器', () => {
    const card = makeCard();
    const img = card.querySelector('img')!;
    const host = ensureCoverHost(img as HTMLElement);
    expect(host.className).toBe(COVER_HOST_CLASS);
    expect(host.style.position).toBe('relative');
    expect(host.parentElement).toBe(card);
    expect(host.querySelector('img.poster')).toBe(img);
    expect(img.parentElement).toBe(host);
    card.remove();
  });

  it('普通封面原样返回，不包裹', () => {
    const card = makeCard();
    const frame = document.createElement('div');
    frame.className = 'photo-frame';
    card.appendChild(frame);
    expect(ensureCoverHost(frame)).toBe(frame);
    expect(frame.parentElement).toBe(card);
    card.remove();
  });

  it('内联封面归一为 block，覆盖物才能落在封面盒内', () => {
    const card = makeCard();
    // jsdom 无默认 a 内联样式，显式设内联前置；浏览器真站/合成页同形态。
    card.style.display = 'inline';
    const host = ensureCoverHost(card);
    expect(host).toBe(card);
    expect(host.style.display).toBe('block');
    expect(getComputedStyle(host).display).toBe('block');
    card.remove();
  });

  it('重复调用返回同一容器（幂等），覆盖物挂载不重复包裹', () => {
    const card = makeCard();
    const img = card.querySelector('img')!;
    const first = ensureCoverHost(img as HTMLElement);
    const second = ensureCoverHost(img as HTMLElement);
    expect(second).toBe(first);
    expect(card.querySelectorAll('.' + COVER_HOST_CLASS)).toHaveLength(1);
    card.remove();
  });

  it('无父节点的封面原样返回，不抛错', () => {
    const orphan = document.createElement('img');
    expect(ensureCoverHost(orphan)).toBe(orphan);
  });
});