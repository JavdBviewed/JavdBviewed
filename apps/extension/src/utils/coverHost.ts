/**
 * @file coverHost.ts
 * @description 列表卡封面挂载宿主：播放入口/演员水印/源数徽章都绝对定位挂在封面容器上。
 *              JavDB/JavBus 封面是普通元素（.cover/.photo-frame），JAVLibrary 是链接包裹（.video > a），
 *              但 AVMOO 封面是替换元素 img.poster 本身——替换元素的绝对定位子元素不产生布局盒（rect 恒 0），
 *              覆盖物会整体消失。挂覆盖物前经本函数归一：IMG 封面外包一层定位容器，普通封面原样返回。
 * @module utils
 */

/** 封面定位容器类名（覆盖物的定位基准）。 */
export const COVER_HOST_CLASS = 'x-jdb-cover-host';

/**
 * 归一封面挂载宿主：传入替换元素（IMG）时包一层 position:relative 的容器并返回容器；
 * 普通元素原样返回。同一封面重复调用返回同一容器（幂等）。
 */
export function ensureCoverHost(cover: HTMLElement): HTMLElement {
    if (cover.tagName !== 'IMG') {
        // 内联封面（JAVLibrary 的 .video > a）行盒按 strut 高算（实测 17px），
        // 左下绝对定位覆盖物会溢出封面顶边；归一为 block 让封面盒等于内容盒。
        if (getComputedStyle(cover).display === 'inline') cover.style.display = 'block';
        return cover;
    }
    const parent = cover.parentElement;
    if (!parent) return cover;
    // 已在容器内（重复调用）：直接返回容器，不再嵌套包裹。
    if (parent.classList.contains(COVER_HOST_CLASS)) return parent;
    const existing = parent.querySelector<HTMLElement>(':scope > .' + COVER_HOST_CLASS);
    if (existing) return existing;
    const host = document.createElement('div');
    host.className = COVER_HOST_CLASS;
    host.style.position = 'relative';
    parent.insertBefore(host, cover);
    host.appendChild(cover);
    return host;
}