/**
 * @file coverActions.test.ts
 * @description JavBus 列表封面悬停操作（设计稿 F9）测试：操作组装配与幂等、开关移除、F7 徽标迁移、
 *              封面图 URL 复制（clipboard 与按钮反馈）、外站弹层（引擎过滤/新标签打开/外部点击与 Esc 关闭）、
 *              释放回收。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createCoverActionsMount,
    type CoverActionsMount,
} from '../../apps/extension/src/features/listEnhancement/coverActions';
import { DEFAULT_SEARCH_ENGINES } from '../../apps/extension/src/features/externalSearch/domain/searchEngines';

const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../../apps/extension/src/platform/browser/toast', () => ({ showToast }));

const ORIGIN = 'https://www.javbus.com';

/** 列表卡夹具：与真站同构（.item > a.movie-box > .photo-frame > img）。 */
const cardHtml = (code: string, imgSrc: string): string =>
    `<div class="item"><a class="movie-box" href="${ORIGIN}/${code}">`
    + `<div class="photo-frame"><img src="${imgSrc}" title="${code}"></div>`
    + `</a></div>`;

let mount: CoverActionsMount;
let enabled: boolean;
let writeText: ReturnType<typeof vi.fn>;
let openSpy: ReturnType<typeof vi.spyOn>;

/** 渲染单卡并装配挂载器，返回卡片句柄。 */
const renderCard = (code = 'FJIN-179', imgSrc = `${ORIGIN}/pics/thumb/FJIN-179.jpg`): HTMLElement => {
    document.body.innerHTML = `<div id="waterfall">${cardHtml(code, imgSrc)}</div>`;
    const card = document.querySelector<HTMLElement>('#waterfall .item');
    if (!card) throw new Error('列表卡缺失');
    mount.decorateCard(card);
    return card;
};

const groupOf = (card: HTMLElement): HTMLElement | null => card.querySelector<HTMLElement>('.x-jdb-cover-actions');
const copyBtnOf = (card: HTMLElement): HTMLButtonElement | null => card.querySelector<HTMLButtonElement>('.x-jdb-cover-action-copy');
const extBtnOf = (card: HTMLElement): HTMLButtonElement | null => card.querySelector<HTMLButtonElement>('.x-jdb-cover-action-ext');
const popOf = (): HTMLElement | null => document.querySelector<HTMLElement>('.x-jdb-cover-ext-pop');

/** 等待剪贴板 Promise 与 toast 微任务链走完。 */
const settle = async (): Promise<void> => {
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
};

beforeEach(() => {
    enabled = true;
    showToast.mockClear();
    writeText = vi.fn(async () => undefined);
    Object.defineProperty(globalThis.navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
        writable: true,
    });
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    mount = createCoverActionsMount({ isEnabled: () => enabled });
});

afterEach(() => {
    mount.dispose();
    document.body.replaceChildren();
    document.head.querySelectorAll('style[id="x-jdb-cover-actions-style"]').forEach((node) => node.remove());
    openSpy.mockRestore();
});

describe('操作组装配', () => {
    it('建操作组与「封面」「外站 ▾」两枚按钮，重复装配不重复追加', () => {
        const card = renderCard();
        mount.decorateCard(card);
        expect(document.querySelectorAll('.x-jdb-cover-actions')).toHaveLength(1);
        expect(copyBtnOf(card)?.textContent).toBe('封面');
        expect(extBtnOf(card)?.textContent).toBe('外站 ▾');
    });

    it('封面悬停显隐操作组：mouseenter 显示、mouseleave 隐藏', () => {
        const card = renderCard();
        const group = groupOf(card);
        const cover = card.querySelector<HTMLElement>('.photo-frame');
        expect(group?.style.opacity).toBe('');
        cover?.dispatchEvent(new MouseEvent('mouseenter'));
        expect(group?.style.opacity).toBe('1');
        cover?.dispatchEvent(new MouseEvent('mouseleave'));
        expect(group?.style.opacity).toBe('0');
    });

    it('悬停弹窗与操作组矩形相交时隐藏操作组，移除后恢复', async () => {
        const card = renderCard();
        const group = groupOf(card);
        const cover = card.querySelector<HTMLElement>('.photo-frame');
        if (!group || !cover) throw new Error('操作组或封面缺失');
        group.getBoundingClientRect = () => ({ left: 100, top: 100, right: 200, bottom: 120 } as DOMRect);
        cover.dispatchEvent(new MouseEvent('mouseenter'));
        expect(group.style.opacity).toBe('1');
        const pop = document.createElement('div');
        pop.className = 'x-javbus-comment-pop';
        pop.getBoundingClientRect = () => ({ left: 150, top: 110, right: 400, bottom: 500 } as DOMRect);
        document.body.appendChild(pop);
        // 弹窗先 append 后定位/填充：MutationObserver 的 setTimeout 排在 settle 定时器之后，需等两轮宏任务。
        await settle();
        await settle();
        expect(group.style.opacity).toBe('0');
        pop.remove();
        await settle();
        await settle();
        expect(group.style.opacity).toBe('1');
    });

    it('开关关闭时移除操作组', () => {
        const card = renderCard();
        expect(groupOf(card)).not.toBeNull();
        enabled = false;
        mount.decorateCard(card);
        expect(groupOf(card)).toBeNull();
    });

    it('F7 徽标已挂封面时迁入操作组且排于按钮之后', () => {
        const card = renderCard();
        const badge = document.createElement('span');
        badge.className = 'x-cover-gallery-badge';
        card.querySelector<HTMLElement>('.photo-frame')?.appendChild(badge);
        mount.decorateCard(card);
        const group = groupOf(card);
        expect(badge.parentElement).toBe(group);
        expect(group?.children[0]?.className).toBe('x-jdb-cover-action-copy');
        expect(group?.children[group.children.length - 1]).toBe(badge);
    });
});

describe('封面复制', () => {
    it('复制解析后的封面图绝对 URL 并 toast 成功，按钮短暂变「已复制」', async () => {
        const card = renderCard();
        copyBtnOf(card)?.click();
        await settle();
        expect(writeText).toHaveBeenCalledWith(`${ORIGIN}/pics/thumb/FJIN-179.jpg`);
        expect(showToast).toHaveBeenCalledWith('已复制封面链接', 'success');
        expect(copyBtnOf(card)?.textContent).toBe('已复制');
    });

    it('无封面图时 toast 错误且不写剪贴板', async () => {
        const card = renderCard('FJIN-179', '');
        copyBtnOf(card)?.click();
        await settle();
        expect(writeText).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith('封面图不存在，无法复制', 'error');
    });
});

describe('外站弹层', () => {
    it('弹层列出第三方站入口（排除当前站），点击新标签打开搜索页并关闭', () => {
        const card = renderCard();
        extBtnOf(card)?.click();
        const pop = popOf();
        expect(pop).not.toBeNull();
        const items = Array.from(pop?.querySelectorAll('.x-jdb-cover-ext-item') ?? []);
        const names = items.map((item) => item.textContent);
        const javbusName = DEFAULT_SEARCH_ENGINES.find((engine) => engine.id === 'javbus')?.name;
        expect(names).toContain('JAVLib');
        expect(javbusName === undefined || names).not.toContain(javbusName);

        const javlib = DEFAULT_SEARCH_ENGINES.find((engine) => engine.id === 'javlib');
        items.find((item) => item.textContent === 'JAVLib')?.click();
        expect(openSpy).toHaveBeenCalledWith(
            `https://www.javlibrary.com/cn/vl_searchbyid.php?keyword=FJIN-179`,
            '_blank',
            'noopener,noreferrer',
        );
        expect(popOf()).toBeNull();
    });

    it('番号去日期后缀：FJIN-179_2026-12-31 与 FJIN-179 打开同一搜索页', () => {
        const card = renderCard('FJIN-179_2026-12-31');
        extBtnOf(card)?.click();
        const item = Array.from(popOf()?.querySelectorAll('.x-jdb-cover-ext-item') ?? [])
            .find((node) => node.textContent === 'JAVLib');
        item?.click();
        expect(openSpy).toHaveBeenCalledWith(
            'https://www.javlibrary.com/cn/vl_searchbyid.php?keyword=FJIN-179',
            '_blank',
            'noopener,noreferrer',
        );
    });

    it('外部点击与 Esc 均关闭弹层，再点外站按钮重新打开', () => {
        const card = renderCard();
        extBtnOf(card)?.click();
        expect(popOf()).not.toBeNull();
        document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(popOf()).toBeNull();
        extBtnOf(card)?.click();
        expect(popOf()).not.toBeNull();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(popOf()).toBeNull();
    });
});

describe('释放', () => {
    it('dispose 移除操作组、弹层与样式节点', () => {
        const card = renderCard();
        extBtnOf(card)?.click();
        expect(popOf()).not.toBeNull();
        mount.dispose();
        expect(groupOf(card)).toBeNull();
        expect(popOf()).toBeNull();
        expect(document.getElementById('x-jdb-cover-actions-style')).toBeNull();
    });
});