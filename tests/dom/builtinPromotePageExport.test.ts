// @vitest-environment-options {"url": "https://javdb.com/users/watched_videos"}
/**
 * 内置升格 #8 清单页导出工具：initExportFeature 门控消费用例（2026-11-19 Batch B）。
 * 关=即便 URL 命中导出清单模式也零注入；开（默认）=注入导出工具条。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { initExportFeature } from '../../apps/extension/src/features/pageExport/content';

describe('内置升格：清单页导出工具门控', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="toolbar" class="toolbar"></div>';
    });

    it('存量无键=开：清单页注入导出按钮与页数输入', () => {
        initExportFeature({} as any);
        expect(document.getElementById('maxPageInput')).not.toBeNull();
        expect(document.body.textContent).toContain('导出页面数据');
    });

    it('显式 false=关：零注入', () => {
        initExportFeature({ userExperience: { enablePageExportToolbar: false } } as any);
        expect(document.getElementById('maxPageInput')).toBeNull();
        expect(document.body.textContent).not.toContain('导出页面数据');
    });
});
