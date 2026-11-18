/**
 * @file detailAnchors.ts
 * @description 锚点优化 installer（WP-B2 #23）：JavBus/MissAV 详情页悬浮定位按钮（TOP + 磁力区）。
 *              磁力区锚只消费适配器 bindings.nativeMagnets 的 DOM 根，点击时复核在位性，不重复解析；
 *              评论区锚点待适配器绑定面考证（#21 待考）后追加。JavDB 侧由遗留
 *              anchorOptimizationManager 链路承担，本 installer 不在 javdb 装配（assembleOn），老链路行为逐字不变。
 * @module apps/content/installers
 */
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementHandle, EnhancementInstaller } from './types';

const PANEL_ID = 'jdb-detail-anchor-panel';
const STYLE_ID = 'jdb-detail-anchor-panel-style';

const PANEL_CSS = `
#${PANEL_ID} { position: fixed; z-index: 9998; display: flex; flex-direction: column; gap: 8px; right: 16px; }
#${PANEL_ID}.jdb-anchor-right-center { top: 50%; transform: translateY(-50%); }
#${PANEL_ID}.jdb-anchor-right-bottom { bottom: 24px; }
#${PANEL_ID} button { cursor: pointer; border-radius: 8px; padding: 8px 10px; font-size: 12px; opacity: .88; }
#${PANEL_ID} button:hover { opacity: 1; }
`;

interface AnchorButtonSpec {
    readonly target: 'top' | 'magnets';
    readonly label: string;
}

function createDetailAnchorsHandle(initialSettings: ExtensionSettings): EnhancementHandle {
    let settings = initialSettings;
    let lastPage: SitePage | undefined;
    let panel: HTMLElement | undefined;

    function panelEnabled(): boolean {
        return settings.userExperience?.enableAnchorOptimization === true;
    }

    function teardown(): void {
        panel?.remove();
        panel = undefined;
        if (document.getElementById(STYLE_ID)) document.getElementById(STYLE_ID)!.remove();
    }

    function scrollToElement(root: Element): void {
        const top = root.getBoundingClientRect().top + window.scrollY - 10;
        window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }

    function buildButtons(page: SitePage): AnchorButtonSpec[] {
        const buttons: AnchorButtonSpec[] = [];
        buttons.push({ target: 'top', label: 'TOP' });
        // 磁力区锚仅在适配器暴露原生磁链根（JavBus 详情表）时挂载；MissAV 无该绑定面。
        if (page.bindings?.nativeMagnets?.root) buttons.push({ target: 'magnets', label: '磁力区' });
        return buttons;
    }

    function apply(page: SitePage): void {
        if (page.snapshot.kind !== 'detail' || !panelEnabled()) { teardown(); return; }
        const buttons = buildButtons(page);
        const position = settings.anchorOptimization?.buttonPosition === 'right-bottom' ? 'jdb-anchor-right-bottom' : 'jdb-anchor-right-center';
        if (!panel || !panel.isConnected || panel.className !== `jdb-anchor-panel ${position}`) {
            teardown();
            if (!document.getElementById(STYLE_ID)) {
                const style = document.createElement('style');
                style.id = STYLE_ID;
                style.textContent = PANEL_CSS;
                document.head.appendChild(style);
            }
            panel = document.createElement('div');
            panel.id = PANEL_ID;
            panel.className = `jdb-anchor-panel ${position}`;
            for (const spec of buttons) {
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.anchorTarget = spec.target;
                button.textContent = spec.label;
                button.addEventListener('click', () => {
                    if (spec.target === 'top') { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
                    const root = lastPage?.bindings?.nativeMagnets?.root;
                    if (root?.isConnected) scrollToElement(root);
                });
                panel.appendChild(button);
            }
            document.body.appendChild(panel);
        }
    }

    return {
        update: (page: SitePage) => { lastPage = page; apply(page); },
        reconfigure: (next: ExtensionSettings) => {
            settings = next;
            if (lastPage) apply(lastPage); else teardown();
        },
        dispose: () => { lastPage = undefined; teardown(); },
    };
}

export const detailAnchorsInstaller: EnhancementInstaller = {
    id: 'detailAnchors',
    features: [
        { feature: '锚点优化', sites: ['javbus', 'missav'], note: '详情页 TOP+磁力区悬浮锚（磁力区随适配器 nativeMagnets 绑定在位）；评论区锚点待适配器绑定面考证（#21 待考）；JavDB 侧由遗留 anchorOptimizationManager 链路承担' },
    ],
    gatedByDetailMaster: true,
    assembleOn: ['javbus', 'missav'],
    create(_ctx, settings) {
        return createDetailAnchorsHandle(settings);
    },
};
