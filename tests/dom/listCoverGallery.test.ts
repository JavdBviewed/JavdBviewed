/**
 * @file listCoverGallery.test.ts
 * @description JavBus 列表封面轻量图片画廊（设计稿 F7）：徽标出现条件与 n 值、打开画廊主图与计数、
 *              左右键与滚轮翻页及越界钳制、日夜主题取色分支、关闭回收与释放。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCoverGalleryMount, type CoverGalleryMount } from '../../apps/extension/src/features/listEnhancement/coverGallery';
import type { Theme } from '../../apps/extension/src/shared/theme';

const ORIGIN = 'https://www.javbus.com';
const DETAIL_URL = `${ORIGIN}/SSIS-001`;
const MAIN_IMAGE = `${ORIGIN}/pics/cover/SSIS-001_b.jpg`;
const SAMPLE_1 = `${ORIGIN}/pics/sample/SSIS-001_1.jpg`;
const SAMPLE_2 = `${ORIGIN}/pics/sample/SSIS-001_2.jpg`;

/** 列表卡夹具：与真站同构（.item > a.movie-box > .photo-frame > img + .photo-info）。 */
const cardHtml = (code: string): string =>
  `<div class="item"><a class="movie-box" href="${ORIGIN}/${code}">`
  + `<div class="photo-frame"><img src="${ORIGIN}/pics/thumb/${code}.jpg" title="${code}"></div>`
  + `<div class="photo-info"><span>${code}</span></div></a></div>`;

/** 详情页夹具：封面主图（a.bigImage）+ 图集缩略图（#sample-waterfall a.sample-box），与真站同构。 */
const detailHtml = (main: string, thumbs: string[]): string =>
  '<div class="container"><div class="screencap">'
  + (main === '' ? '' : `<a class="bigImage" href="${main}"><img src="${main}"></a>`)
  + '</div><div id="sample-waterfall">'
  + thumbs.map((src) => `<a class="sample-box" href="${src}"><div class="photo-frame"><img src="${src}"></div></a>`).join('')
  + '</div></div>';

let mount: CoverGalleryMount;
let enabled: boolean;
let theme: Theme;
let fetchMap: Map<string, string>;
let fetchCalls: string[];

/** 等待抓取链（微任务 + 宏任务）走完。 */
const settle = async (): Promise<void> => {
  await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
};

/** 渲染列表卡并逐卡装配挂载器。 */
const renderCards = (codes: string[]): HTMLElement[] => {
  document.body.innerHTML = `<div id="waterfall">${codes.map(cardHtml).join('')}</div>`;
  const cards = [...document.querySelectorAll<HTMLElement>('#waterfall .item')];
  cards.forEach((card) => mount.decorateCard(card));
  return cards;
};

const coverOf = (card: HTMLElement): HTMLElement => {
  const cover = card.querySelector<HTMLElement>('.photo-frame');
  if (!cover) throw new Error('封面容器缺失');
  return cover;
};

const badgeOf = (card: HTMLElement): HTMLElement | null => card.querySelector<HTMLElement>('.x-cover-gallery-badge');
const overlayOf = (): HTMLElement | null => document.querySelector<HTMLElement>('.x-cover-gallery-overlay');
const panelOf = (): HTMLElement | null => document.querySelector<HTMLElement>('.x-cover-gallery-panel');
const mainOf = (): HTMLImageElement | null => document.querySelector<HTMLImageElement>('.x-cover-gallery-main');
const countOf = (): HTMLElement | null => document.querySelector<HTMLElement>('.x-cover-gallery-count');
const thumbOf = (index: number): HTMLImageElement | null => document.querySelectorAll<HTMLImageElement>('.x-cover-gallery-thumb')[index] ?? null;
const closeBtnOf = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>('.x-cover-gallery-close');

const hoverCover = (card: HTMLElement): void => { coverOf(card).dispatchEvent(new MouseEvent('mouseenter')); };
const leaveCover = (card: HTMLElement): void => { coverOf(card).dispatchEvent(new MouseEvent('mouseleave')); };
const pressKey = (key: string): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key })); };

/** 悬停→抓取→出徽标→点开画廊，返回卡片句柄（三图图集：主图 + 2 缩略）。 */
const openWithThree = async (): Promise<HTMLElement> => {
  fetchMap.set(DETAIL_URL, detailHtml(MAIN_IMAGE, [SAMPLE_1, SAMPLE_2]));
  const [card] = renderCards(['SSIS-001']);
  if (!card) throw new Error('列表卡缺失');
  hoverCover(card);
  await settle();
  const badge = badgeOf(card);
  if (!badge) throw new Error('徽标缺失');
  badge.click();
  return card;
};

beforeEach(() => {
  enabled = true;
  theme = 'light';
  fetchMap = new Map();
  fetchCalls = [];
  mount = createCoverGalleryMount({
    isEnabled: () => enabled,
    getTheme: () => theme,
    fetchDetail: async (url: string) => { fetchCalls.push(url); return fetchMap.get(url) ?? null; },
  });
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  mount.dispose();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[id="x-cover-gallery-style"]').forEach((node) => node.remove());
});

describe('徽标出现条件与 n 值', () => {
  it('悬停封面抓取详情页后出徽标，n 为图集图数（主图+缩略图）', async () => {
    fetchMap.set(DETAIL_URL, detailHtml(MAIN_IMAGE, [SAMPLE_1, SAMPLE_2]));
    const [card] = renderCards(['SSIS-001']);
    if (!card) throw new Error('列表卡缺失');
    hoverCover(card);
    await settle();
    const badge = badgeOf(card);
    expect(badge?.style.display).not.toBe('none');
    expect(badge?.textContent).toBe('图集 3');
  });

  it('功能关闭时不出徽标，也不抓取详情页', async () => {
    enabled = false;
    fetchMap.set(DETAIL_URL, detailHtml(MAIN_IMAGE, []));
    const [card] = renderCards(['SSIS-001']);
    if (!card) throw new Error('列表卡缺失');
    hoverCover(card);
    await settle();
    expect(fetchCalls).toHaveLength(0);
    expect(badgeOf(card)?.style.display).toBe('none');
  });

  it('抓取失败或详情页无图时不出徽标；失败不缓存，再次悬停重试', async () => {
    const [card] = renderCards(['SSIS-001']);
    if (!card) throw new Error('列表卡缺失');
    hoverCover(card);
    await settle();
    expect(badgeOf(card)?.style.display).toBe('none');
    fetchMap.set(DETAIL_URL, detailHtml(MAIN_IMAGE, [SAMPLE_1]));
    hoverCover(card);
    await settle();
    expect(fetchCalls).toHaveLength(2);
    expect(badgeOf(card)?.style.display).not.toBe('none');
    expect(badgeOf(card)?.textContent).toBe('图集 2');
  });

  it('抓取未决时离开封面不出徽标；再次悬停命中缓存不重复抓取', async () => {
    fetchMap.set(DETAIL_URL, detailHtml(MAIN_IMAGE, []));
    const [card] = renderCards(['SSIS-001']);
    if (!card) throw new Error('列表卡缺失');
    hoverCover(card);
    leaveCover(card);
    await settle();
    expect(badgeOf(card)?.style.display).toBe('none');
    hoverCover(card);
    await settle();
    expect(badgeOf(card)?.style.display).not.toBe('none');
    expect(fetchCalls).toHaveLength(1);
  });

  it('F9 操作组存在时徽标挂入组内（同排，不直挂封面）', async () => {
    document.body.innerHTML = `<div id="waterfall"><div class="item"><a class="movie-box" href="${ORIGIN}/SSIS-001">`
      + `<div class="photo-frame"><img src="${ORIGIN}/pics/thumb/SSIS-001.jpg"><div class="x-jdb-cover-actions"></div></div>`
      + `</a></div></div>`;
    const [card] = [...document.querySelectorAll<HTMLElement>('#waterfall .item')];
    if (!card) throw new Error('列表卡缺失');
    const group = card.querySelector<HTMLElement>('.x-jdb-cover-actions');
    if (!group) throw new Error('操作组缺失');
    mount.decorateCard(card);
    fetchMap.set(DETAIL_URL, detailHtml(MAIN_IMAGE, [SAMPLE_1, SAMPLE_2]));
    hoverCover(card);
    await settle();
    const badge = badgeOf(card);
    expect(badge).not.toBeNull();
    expect(badge?.parentElement).toBe(group);
  });
});

describe('打开画廊：主图与计数', () => {
  it('点击徽标打开画廊：主图为图集首图，计数 1 / 3，缩略图条完整', async () => {
    await openWithThree();
    expect(overlayOf()).not.toBeNull();
    expect(mainOf()?.getAttribute('src')).toBe(MAIN_IMAGE);
    expect(countOf()?.textContent).toBe('1 / 3');
    expect(document.querySelectorAll('.x-cover-gallery-thumb')).toHaveLength(3);
  });

  it('点击缩略图跳转到对应图片，且不关闭画廊', async () => {
    await openWithThree();
    const thumb = thumbOf(2);
    if (!thumb) throw new Error('缩略图缺失');
    thumb.click();
    expect(countOf()?.textContent).toBe('3 / 3');
    expect(mainOf()?.getAttribute('src')).toBe(SAMPLE_2);
    expect(overlayOf()).not.toBeNull();
  });
});

describe('翻页与越界钳制', () => {
  it('ArrowRight 后翻、末张钳制；ArrowLeft 前翻、首张钳制', async () => {
    await openWithThree();
    pressKey('ArrowRight');
    expect(countOf()?.textContent).toBe('2 / 3');
    expect(mainOf()?.getAttribute('src')).toBe(SAMPLE_1);
    pressKey('ArrowRight');
    expect(countOf()?.textContent).toBe('3 / 3');
    pressKey('ArrowRight');
    expect(countOf()?.textContent).toBe('3 / 3');
    expect(mainOf()?.getAttribute('src')).toBe(SAMPLE_2);
    pressKey('ArrowLeft');
    expect(countOf()?.textContent).toBe('2 / 3');
    pressKey('ArrowLeft');
    pressKey('ArrowLeft');
    expect(countOf()?.textContent).toBe('1 / 3');
    expect(mainOf()?.getAttribute('src')).toBe(MAIN_IMAGE);
  });

  it('选中缩略框跟随当前索引，恒红描边', async () => {
    await openWithThree();
    expect(thumbOf(0)?.style.borderTopColor).toBe('rgb(211, 47, 47)');
    pressKey('ArrowRight');
    expect(thumbOf(0)?.style.borderTopColor).not.toBe('rgb(211, 47, 47)');
    expect(thumbOf(1)?.style.borderTopColor).toBe('rgb(211, 47, 47)');
  });

  it('滚轮翻页：下滚后翻、上滚前翻', async () => {
    await openWithThree();
    const overlay = overlayOf();
    if (!overlay) throw new Error('遮罩缺失');
    overlay.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
    expect(countOf()?.textContent).toBe('2 / 3');
    overlay.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
    expect(countOf()?.textContent).toBe('1 / 3');
  });
});

describe('日夜主题取色分支', () => {
  it('日主题：白面板+浅描边+浅灰遮罩', async () => {
    await openWithThree();
    const panel = panelOf();
    if (!panel) throw new Error('面板缺失');
    expect(panel.style.backgroundColor).toBe('rgb(255, 255, 255)');
    expect(panel.style.borderTopColor).toBe('rgb(217, 217, 217)');
    expect(overlayOf()?.style.backgroundColor).toBe('rgba(240, 240, 240, 0.94)');
  });

  it('夜主题：纯黑面板+深描边+纯黑遮罩；缩略图选中框恒红', async () => {
    await openWithThree();
    pressKey('Escape');
    theme = 'dark';
    const card = await openWithThree();
    const panel = panelOf();
    if (!panel) throw new Error('面板缺失');
    expect(panel.style.backgroundColor).toBe('rgb(0, 0, 0)');
    expect(panel.style.borderTopColor).toBe('rgb(61, 61, 61)');
    expect(overlayOf()?.style.backgroundColor).toBe('rgba(0, 0, 0, 0.94)');
    expect(thumbOf(0)?.style.borderTopColor).toBe('rgb(211, 47, 47)');
    expect(badgeOf(card)?.style.display).not.toBe('none');
  });

  it('徽标日夜恒白底红描边（样式字面量）', async () => {
    const [card] = renderCards(['SSIS-001']);
    if (!card) throw new Error('列表卡缺失');
    hoverCover(card);
    await settle();
    const style = document.getElementById('x-cover-gallery-style');
    expect(style?.textContent).toContain('border: 1px solid #d32f2f');
    expect(style?.textContent).toContain('background: #ffffff');
  });
});

describe('关闭回收与释放', () => {
  it('✕、Esc、遮罩点击均关闭；关闭后按键不再响应，可重新打开且索引复位', async () => {
    const card = await openWithThree();
    closeBtnOf()?.click();
    expect(overlayOf()).toBeNull();
    pressKey('ArrowRight');
    expect(overlayOf()).toBeNull();
    badgeOf(card)?.click();
    expect(overlayOf()).not.toBeNull();
    expect(countOf()?.textContent).toBe('1 / 3');
    pressKey('Escape');
    expect(overlayOf()).toBeNull();
    badgeOf(card)?.click();
    overlayOf()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(overlayOf()).toBeNull();
  });

  it('dispose 移除徽标、样式与已打开的画廊，之后悬停不再重建', async () => {
    fetchMap.set(DETAIL_URL, detailHtml(MAIN_IMAGE, [SAMPLE_1]));
    const [card] = renderCards(['SSIS-001']);
    if (!card) throw new Error('列表卡缺失');
    hoverCover(card);
    await settle();
    expect(badgeOf(card)?.style.display).not.toBe('none');
    badgeOf(card)?.click();
    expect(overlayOf()).not.toBeNull();
    mount.dispose();
    expect(overlayOf()).toBeNull();
    expect(badgeOf(card)).toBeNull();
    expect(document.getElementById('x-cover-gallery-style')).toBeNull();
    hoverCover(card);
    await settle();
    expect(badgeOf(card)).toBeNull();
  });

  it('rescan 批量装配后续新增的卡片', async () => {
    document.body.innerHTML = '<div id="waterfall"></div>';
    mount.rescan();
    document.getElementById('waterfall')?.insertAdjacentHTML('beforeend', cardHtml('SSIS-001'));
    fetchMap.set(DETAIL_URL, detailHtml(MAIN_IMAGE, [SAMPLE_1]));
    mount.rescan();
    const card = document.querySelector<HTMLElement>('#waterfall .item');
    if (!card) throw new Error('列表卡缺失');
    hoverCover(card);
    await settle();
    expect(badgeOf(card)?.style.display).not.toBe('none');
    expect(badgeOf(card)?.textContent).toBe('图集 2');
  });
});