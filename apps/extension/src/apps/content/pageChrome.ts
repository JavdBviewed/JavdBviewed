/**
 * @file pageChrome.ts
 * @description pageChrome
 * @module apps/content
 */
import { log } from '../../features/contentState';
import { isNavbarBadgeEnabled } from '../../shared/utils/builtinPromoteGates';

/**
 * 设置变更后重算导航栏角标：开=注入（幂等）；关=移除已注入节点。
 * 「导航栏助手角标」门控入口（内置升格 2026-11-19）。
 */
export function resyncNavbarBadge(settings: any): void {
    if (isNavbarBadgeEnabled(settings)) {
        injectNavbarBadge();
        return;
    }
    try {
        document.getElementById('javdb-ext-badge')?.remove();
    } catch (e) {
        log('Failed to remove navbar badge:', e as any);
    }
}

export function injectNavbarBadge(): void {
    try {
        if (document.getElementById('javdb-ext-badge')) return;

        const navbarEnd = document.querySelector('#navbar-menu-user .navbar-end') as HTMLElement | null;
        if (!navbarEnd) return;

        const badge = document.createElement('div');
        badge.id = 'javdb-ext-badge';
        badge.className = 'navbar-item';
        badge.innerHTML = `
            <span style="
                display: inline-flex;
                align-items: center;
                gap: 5px;
                font-size: 12px;
                padding: 3px 8px;
                border-radius: 12px;
                background: rgba(59, 130, 246, 0.15);
                color: #60a5fa;
                border: 1px solid rgba(59, 130, 246, 0.3);
                white-space: nowrap;
                cursor: default;
                user-select: none;
            " title="Jav 助手已启用">
                <svg width="8" height="8" viewBox="0 0 8 8" fill="none" style="flex-shrink:0">
                    <circle cx="4" cy="4" r="4" fill="#3b82f6" opacity="0.4"/>
                    <circle cx="4" cy="4" r="2.5" fill="#60a5fa"/>
                </svg>
                Jav 助手已启用
            </span>
        `;

        navbarEnd.insertBefore(badge, navbarEnd.firstChild);
        log('Navbar badge injected');
    } catch (error) {
        log('Error injecting navbar badge:', error);
    }
}

