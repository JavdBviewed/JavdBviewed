/**
 * @file privacyContentBlurRuntimeWiring.test.ts
 * @description 内容页截图模糊在两条内容入口上都装配：新站点入口（JavBus / MissAV）不再是空白
 * @module tests/extension
 *
 * 根因补记：控制器此前只在 `javdbContent.ts` 里 new 出来，而公共入口只有站点身份是 javdb 时才走那条路；
 * JavBus / MissAV 走 `siteContent.ts`，那条路上根本没装过模糊——所以哪怕站点表与域名判定都修好了，
 * 这些页面上还是一条都不会糊。这里把「两条入口都装配、且重复装配不产生第二个控制器」钉住。
 *
 * 只用假 URL 与假配置：不访问真实站点。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    disposeContentScreenshotBlur,
    installContentScreenshotBlur,
    isContentScreenshotPage,
} from '../../apps/extension/src/apps/content/contentScreenshotBlurRuntime';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';

const BLUR_CLASS = 'jdb-content-privacy-blur';

/** 内容页开关打开的假设置（逐站格故意只写 javdb / javbus，模拟存量配置）。 */
function settingsWithContentPagesOn() {
    return {
        ...DEFAULT_SETTINGS,
        privacy: {
            ...DEFAULT_SETTINGS.privacy,
            screenshotMode: {
                ...DEFAULT_SETTINGS.privacy.screenshotMode,
                enabled: true,
                contentPages: {
                    enabled: true,
                    sites: { javdb: true, javbus: true },
                    blurTitles: true,
                    blurImages: true,
                },
            },
        },
    } as never;
}

function cardPage(host: string, pathname: string, html: string): URL {
    document.body.innerHTML = html;
    return new URL(`https://${host}${pathname}`);
}

describe('内容页截图模糊的入口装配', () => {
    beforeEach(() => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    });

    afterEach(() => {
        disposeContentScreenshotBlur();
        document.body.innerHTML = '';
        document.querySelector('#jdb-content-privacy-blur-style')?.remove();
    });

    it('MissAV 页面经装配后卡片被糊上（这条入口以前没装过控制器）', () => {
        const location = cardPage('missav.ws', '/', '<div class="thumbnail">A</div><div class="thumbnail">B</div>');

        expect(installContentScreenshotBlur(settingsWithContentPagesOn(), { location })).toBe(true);
        expect(document.querySelectorAll(`.thumbnail.${BLUR_CLASS}`).length).toBe(2);
    });

    it('JavBus 页面同样装配生效', () => {
        const location = cardPage('www.javbus.com', '/ABP-123', '<div class="movie">A</div>');

        expect(installContentScreenshotBlur(settingsWithContentPagesOn(), { location })).toBe(true);
        expect(document.querySelector(`.movie.${BLUR_CLASS}`)).not.toBeNull();
    });

    it('同一条页面重复装配不产生第二个控制器（JavDB 来源页两条入口都会走到这里）', () => {
        const location = cardPage('javdb.com', '/v/abc123', '<div class="video-detail">A</div>');
        const first = installContentScreenshotBlur(settingsWithContentPagesOn(), { location });
        const stylesAfterFirst = document.querySelectorAll('#jdb-content-privacy-blur-style').length;
        const second = installContentScreenshotBlur(settingsWithContentPagesOn(), { location });

        expect(first).toBe(true);
        expect(second).toBe(true);
        expect(document.querySelectorAll('#jdb-content-privacy-blur-style').length, '样式节点不重复').toBe(stylesAfterFirst);
        expect(document.querySelectorAll(`.video-detail.${BLUR_CLASS}`).length).toBe(1);
    });

    it('关着功能开关时不装配，也不留样式节点', () => {
        const location = cardPage('missav.ws', '/', '<div class="thumbnail">A</div>');
        const settings = {
            ...DEFAULT_SETTINGS,
            privacy: {
                ...DEFAULT_SETTINGS.privacy,
                screenshotMode: {
                    ...DEFAULT_SETTINGS.privacy.screenshotMode,
                    contentPages: { ...DEFAULT_SETTINGS.privacy.screenshotMode.contentPages, enabled: false },
                },
            },
        } as never;

        expect(installContentScreenshotBlur(settings, { location })).toBe(false);
        expect(document.querySelector(`.thumbnail.${BLUR_CLASS}`)).toBeNull();
        expect(document.querySelector('#jdb-content-privacy-blur-style')).toBeNull();
    });

    it('非内容页与不相干域名不算需要装配', () => {
        expect(isContentScreenshotPage(settingsWithContentPagesOn(), new URL('https://example.com/v/abc'))).toBe(false);
        expect(isContentScreenshotPage(settingsWithContentPagesOn(), new URL('https://missav.ws/cn/ssis-960'))).toBe(true);
    });

    it('逐站关掉 missav 后这一站不装，其它站照旧', () => {
        const settings = {
            ...DEFAULT_SETTINGS,
            privacy: {
                ...DEFAULT_SETTINGS.privacy,
                screenshotMode: {
                    ...DEFAULT_SETTINGS.privacy.screenshotMode,
                    enabled: true,
                    contentPages: {
                        enabled: true,
                        sites: { javdb: true, javbus: true, missav: false },
                    },
                },
            },
        } as never;

        // 一条页面一个控制器：模拟「换到另一条页面」要先释放上一条
        const missavPage = cardPage('missav.ws', '/', '<div class="thumbnail">A</div>');
        expect(installContentScreenshotBlur(settings, { location: missavPage })).toBe(false);
        expect(document.querySelector(`.thumbnail.${BLUR_CLASS}`)).toBeNull();
        disposeContentScreenshotBlur();

        const javdbPage = cardPage('javdb.com', '/v/abc', '<div class="video-detail">A</div>');
        expect(installContentScreenshotBlur(settings, { location: javdbPage })).toBe(true);
        expect(document.querySelector(`.video-detail.${BLUR_CLASS}`)).not.toBeNull();
    });
});
