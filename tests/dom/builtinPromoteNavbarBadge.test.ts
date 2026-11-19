/**
 * 内置升格 #2 导航栏助手角标：resyncNavbarBadge 消费用例（2026-11-19 Batch B）。
 * 关=移除既有角标且不再注入；开（默认/存量无键）=注入且幂等。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { injectNavbarBadge, resyncNavbarBadge } from '../../apps/extension/src/apps/content/pageChrome';

describe('内置升格：导航栏助手角标门控', () => {
    beforeEach(() => {
        document.body.innerHTML = '<nav id="navbar-menu-user"><div class="navbar-end"><a href="/u">用户</a></div></nav>';
    });

    it('存量无键=开：resync 注入角标', () => {
        resyncNavbarBadge({} as any);
        expect(document.getElementById('javdb-ext-badge')).not.toBeNull();
    });

    it('显式 false=关：resync 移除已注入角标且后续注入调用也不再添加', () => {
        injectNavbarBadge();
        expect(document.getElementById('javdb-ext-badge')).not.toBeNull();
        resyncNavbarBadge({ userExperience: { enableNavbarBadge: false } } as any);
        expect(document.getElementById('javdb-ext-badge')).toBeNull();
    });

    it('关→再开：resync 恢复角标（幂等，无重复节点）', () => {
        resyncNavbarBadge({ userExperience: { enableNavbarBadge: false } } as any);
        resyncNavbarBadge({} as any);
        resyncNavbarBadge({} as any);
        expect(document.querySelectorAll('#javdb-ext-badge')).toHaveLength(1);
    });
});
