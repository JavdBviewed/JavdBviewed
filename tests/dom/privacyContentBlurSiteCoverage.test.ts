/**
 * @file privacyContentBlurSiteCoverage.test.ts
 * @description 内容页截图模糊跟着站点走：MissAV / JavBus 页面确实被糊上，老配置不因缺格被静默跳过
 * @module tests/dom
 *
 * 背景：站点表此前只有 javdb / javbus 两格，主机名也是手抄的两份清单，
 * 于是新站点登记进名册后依然一条都不糊，界面上也看不出来。
 * 现在站点集合取自站点名册、域名取自线路表，逐站开关缺省跟随功能总开关。
 *
 * 只用假 URL 与假配置：不访问真实站点，也不读取任何真实页面。
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import {
    ContentScreenshotBlurController,
    getContentPageKind,
    resolveContentScreenshotSettings,
} from '../../apps/extension/src/features/privacy/content/contentScreenshotBlur';

/** 老配置形状：逐站开关只有 javdb / javbus 两格。 */
const LEGACY_CONTENT_PAGES = { enabled: true, sites: { javdb: true, javbus: true } };

function settingsWith(contentPages: unknown) {
    return { privacy: { screenshotMode: { enabled: true, blurIntensity: 5, contentPages } } };
}

describe('内容页识别 · 站点名册派生', () => {
    it('MissAV 的官方域与语言子域都被认成内容页（此前一律认不出）', () => {
        expect(getContentPageKind(new URL('https://missav.ws/cn/ssis-960'))).toBe('missav-detail');
        expect(getContentPageKind(new URL('https://missav.ai/'))).toBe('missav-list');
        expect(getContentPageKind(new URL('https://missav.ws/actresses/abc'))).toBe('missav-actor');
    });

    it('JavDB / JavBus 的识别结果与改造前一致', () => {
        expect(getContentPageKind(new URL('https://javdb.com/v/abc123'))).toBe('javdb-detail');
        expect(getContentPageKind(new URL('https://javdb570.com/actors/1')))
            .toBe('javdb-actor');
        expect(getContentPageKind(new URL('https://www.javbus.com/ABP-123'))).toBe('javbus-detail');
        expect(getContentPageKind(new URL('https://seejav.cyou/ABP-123'))).toBe('javbus-detail');
    });

    it('仿冒域与不相干域名仍不被认成任何站', () => {
        for (const raw of [
            'https://missav.com/cn/ssis-960',
            'https://missav123.com/',
            'https://javdb.com.evil.com/v/abc',
            'https://eviljavbus.com/ABP-123',
            'https://example.com/v/abc123',
        ]) {
            expect(getContentPageKind(new URL(raw)), raw).toBeNull();
        }
    });

    it('用户自配的线路域名也算进对应站点（配置线路跟着站点走）', () => {
        const routes = { missav: { primary: 'https://missav.my-mirror.example', alternatives: [] } };
        expect(getContentPageKind(new URL('https://missav.my-mirror.example/cn/ssis-960'), routes))
            .toBe('missav-detail');
    });
});

describe('逐站开关 · 存量配置口径', () => {
    it('老配置里没有 missav 这一格 → 跟随功能开关，视为要保护', () => {
        const resolved = resolveContentScreenshotSettings(settingsWith(LEGACY_CONTENT_PAGES));
        expect(resolved.enabled).toBe(true);
        expect(resolved.sites?.missav).toBe(true);
        expect(resolved.sites?.javdb).toBe(true);
    });

    it('missav 显式写了 false → 尊重用户，不保护；其它站点不受影响', () => {
        const resolved = resolveContentScreenshotSettings(settingsWith({
            enabled: true,
            sites: { javdb: true, javbus: true, missav: false },
        }));
        expect(resolved.sites?.missav).toBe(false);
        expect(resolved.sites?.javdb).toBe(true);
    });

    it('功能开关本身关着时，站点格是开也不会糊（缺省跟随的是功能开关）', () => {
        const controller = new ContentScreenshotBlurController(
            document,
            new URL('https://missav.ws/cn/ssis-960'),
        );
        document.body.innerHTML = '<div class="thumbnail"><a class="text-secondary" href="/cn/ssis-960">ABP-123</a></div>';

        expect(controller.initialize(resolveContentScreenshotSettings(settingsWith({
            enabled: false,
            sites: { javdb: true, javbus: true },
        })))).toBe(false);
        expect(document.querySelector('.thumbnail')?.classList.contains('jdb-content-privacy-blur')).toBe(false);
        controller.destroy();
    });
});

describe('真的糊上元素 · 新站点不再静默不生效', () => {
    afterEach(() => {
        document.body.innerHTML = '';
        document.querySelector('#jdb-content-privacy-blur-style')?.remove();
    });

    it('MissAV 作品页：老配置（没有 missav 那一格）也会把标题与播放器糊上', () => {
        document.body.innerHTML = `
            <div class="order-first"><h1 class="text-nord6">ABP-123 标题</h1></div>
            <video data-poster="https://invalid.example/cover.jpg"></video>
            <div class="thumbnail"><a class="text-secondary" href="/cn/abc">相关卡片</a></div>`;
        const controller = new ContentScreenshotBlurController(document, new URL('https://missav.ws/cn/abp-123'));

        expect(controller.initialize(resolveContentScreenshotSettings(settingsWith(LEGACY_CONTENT_PAGES)))).toBe(true);
        expect(document.querySelector('h1.text-nord6')?.classList.contains('jdb-content-privacy-blur')).toBe(true);
        expect(document.querySelector('video')?.classList.contains('jdb-content-privacy-blur')).toBe(true);
        expect(document.querySelector('#jdb-content-privacy-blur-style')).not.toBeNull();
        controller.destroy();
        expect(document.querySelector('h1.text-nord6')?.classList.contains('jdb-content-privacy-blur')).toBe(false);
    });

    it('MissAV 列表页：卡片整块糊上', () => {
        document.body.innerHTML = '<div class="thumbnail"><img src="https://invalid.example/a.jpg"></div>'.repeat(2);
        const controller = new ContentScreenshotBlurController(document, new URL('https://missav.ws/'));

        expect(controller.initialize(resolveContentScreenshotSettings(settingsWith(LEGACY_CONTENT_PAGES)))).toBe(true);
        expect(document.querySelectorAll('.thumbnail.jdb-content-privacy-blur').length).toBe(2);
        controller.destroy();
    });

    it('JavBus 页面：走同一套名册判定，元素被糊上', () => {
        document.body.innerHTML = '<div class="movie-box"><a class="item-link" href="/ABP-123">ABP-123</a></div>';
        const controller = new ContentScreenshotBlurController(document, new URL('https://www.javbus.com/ABP-123'));

        expect(controller.initialize(resolveContentScreenshotSettings(settingsWith(LEGACY_CONTENT_PAGES)))).toBe(true);
        expect(document.querySelector('.movie-box')?.classList.contains('jdb-content-privacy-blur')).toBe(true);
        controller.destroy();
    });

    it('missav 被显式关掉时一条都不糊，JavDB 照旧', () => {
        const off = resolveContentScreenshotSettings(settingsWith({
            enabled: true,
            sites: { javdb: true, javbus: true, missav: false },
        }));

        document.body.innerHTML = '<div class="thumbnail"><a class="text-secondary" href="/cn/abc">ABP-123</a></div>';
        const missavController = new ContentScreenshotBlurController(document, new URL('https://missav.ws/cn/abc'));
        expect(missavController.initialize(off)).toBe(false);
        expect(document.querySelector('.thumbnail')?.classList.contains('jdb-content-privacy-blur')).toBe(false);
        missavController.destroy();

        document.body.innerHTML = '<div class="video-detail">secret</div>';
        const javdbController = new ContentScreenshotBlurController(document, new URL('https://javdb.com/v/abc'));
        expect(javdbController.initialize(off)).toBe(true);
        expect(document.querySelector('.video-detail')?.classList.contains('jdb-content-privacy-blur')).toBe(true);
        javdbController.destroy();
    });
});
