import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../utils/config';
import { contentScreenshotSiteIds, createDefaultContentPagesSites } from '../domain/contentPageProfiles';

describe('content screenshot privacy settings', () => {
    it('defaults ordinary content-page screenshot blur to disabled', () => {
        expect(DEFAULT_SETTINGS.privacy.screenshotMode.contentPages).toEqual({
            enabled: false,
            // 10-06-site-privacy-blur：标题/图片子开关默认双开（缺省即生效）
            blurTitles: true,
            blurImages: true,
            // 逐站默认开，站点集合按名册派生（不再是写死的 javdb / javbus 两格）
            sites: createDefaultContentPagesSites(),
        });
    });

    it('covers exactly the sites the roster protects, no more and no fewer', () => {
        const sites = DEFAULT_SETTINGS.privacy.screenshotMode.contentPages.sites;
        expect(Object.keys(sites).sort()).toEqual([...contentScreenshotSiteIds()].map(String).sort());
        for (const siteId of contentScreenshotSiteIds()) {
            expect(sites[siteId], `站点 ${siteId} 默认应为开`).toBe(true);
        }
    });
});
