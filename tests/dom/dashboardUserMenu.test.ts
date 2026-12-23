/**
 * @file dashboardUserMenu.test.ts
 * @description Dashboard 右上角胶囊菜单 DOM 行为测试（多站点登录态版）
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const vaultMocks = vi.hoisted(() => ({
  readLocalSiteSessionPresence: vi.fn(async () => ({ siteId: 'x', checkable: true, present: false, expiresAt: null })),
}));

vi.mock('../../apps/extension/src/features/cloudSync/siteSessionVault', () => ({
  readLocalSiteSessionPresence: vaultMocks.readLocalSiteSessionPresence,
}));

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Dashboard user menu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '<div id="dashboard-user-menu-root"></div><button id="outside">outside</button>';
    window.history.replaceState({}, '', '/dashboard/dashboard.html');
    vi.spyOn(window, 'open').mockImplementation(() => null);
    vaultMocks.readLocalSiteSessionPresence.mockImplementation(async (siteId: string) => ({
      siteId,
      checkable: true,
      present: siteId === 'javdb',
      expiresAt: null,
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/dashboard/dashboard.html');
  });

  it('renders the four site rows, trigger summary, and no old single-site profile block', async () => {
    const { initDashboardUserMenu } = await import('../../apps/extension/src/dashboard/userMenu');
    initDashboardUserMenu();
    await flush();

    expect(document.getElementById('dashboard-user-menu-trigger')).toBeTruthy();
    expect(document.getElementById('dashboard-user-menu-popover')).toBeTruthy();
    expect(document.getElementById('user-profile-section')).toBeNull();
    expect(document.querySelectorAll('.dashboard-user-menu-site')).toHaveLength(4);

    const rows = Array.from(document.querySelectorAll<HTMLElement>('.dashboard-user-menu-site'));
    expect(rows.find(r => r.dataset.siteId === 'javdb')?.dataset.active).toBe('true');
    expect(rows.find(r => r.dataset.siteId === 'javbus')?.dataset.active).toBe('false');
    expect(document.getElementById('dashboard-user-menu-name')?.textContent).toBe('已登录 1/4');
    expect(document.getElementById('dashboard-user-menu-sites-summary')?.textContent).toBe('1 / 4 生效');
    expect(document.body.textContent).not.toContain('邮箱');
  });

  it('站点列表与 115 网盘之间有分隔线，115 不参与 x / 4 计数', async () => {
    const { initDashboardUserMenu } = await import('../../apps/extension/src/dashboard/userMenu');
    initDashboardUserMenu();
    await flush();

    const list = document.getElementById('dashboard-user-menu-site-list');
    const drive = document.getElementById('dashboard-user-menu-drive');
    const divider = document.querySelector('.dashboard-user-menu-divider');
    expect(divider, '115 行上方应有分隔线').toBeTruthy();
    expect(list?.nextElementSibling).toBe(divider);
    expect(divider?.nextElementSibling).toBe(drive);
    expect(document.getElementById('dashboard-user-menu-sites-summary')?.textContent).toBe('1 / 4 生效');
  });

  it('shows 未登录 and all 未生效 when no site session is present', async () => {
    vaultMocks.readLocalSiteSessionPresence.mockImplementation(async (siteId: string) => ({
      siteId, checkable: true, present: false, expiresAt: null,
    }));
    const { initDashboardUserMenu } = await import('../../apps/extension/src/dashboard/userMenu');
    initDashboardUserMenu();
    await flush();

    expect(document.getElementById('dashboard-user-menu-name')?.textContent).toBe('未登录');
    expect(document.getElementById('dashboard-user-menu-sites-summary')?.textContent).toBe('0 / 4 生效');
    expect(Array.from(document.querySelectorAll<HTMLElement>('.dashboard-user-menu-site'))
      .every(r => r.dataset.active === 'false')).toBe(true);
  });

  it('toggles the popover from the capsule trigger and closes with Escape', async () => {
    const { initDashboardUserMenu } = await import('../../apps/extension/src/dashboard/userMenu');
    initDashboardUserMenu();

    const trigger = document.getElementById('dashboard-user-menu-trigger') as HTMLButtonElement;
    const popover = document.getElementById('dashboard-user-menu-popover') as HTMLElement;
    expect(popover.hidden).toBe(true);

    trigger.click();
    expect(popover.hidden).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popover.hidden).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('sync CTA jumps to the data sync page and closes the menu', async () => {
    const { initDashboardUserMenu } = await import('../../apps/extension/src/dashboard/userMenu');
    initDashboardUserMenu();
    const trigger = document.getElementById('dashboard-user-menu-trigger') as HTMLButtonElement;
    const popover = document.getElementById('dashboard-user-menu-popover') as HTMLElement;
    const syncButton = document.getElementById('dashboard-user-menu-sync-btn') as HTMLButtonElement;

    trigger.click();
    syncButton.click();

    expect(window.location.hash).toBe('#tab-tasks-sync');
    expect(popover.hidden).toBe(true);
  });

  it('navigates to about settings and opens external links in a new tab', async () => {
    const { initDashboardUserMenu } = await import('../../apps/extension/src/dashboard/userMenu');
    initDashboardUserMenu();
    const trigger = document.getElementById('dashboard-user-menu-trigger') as HTMLButtonElement;
    trigger.click();
    (document.querySelector('[data-user-menu-action="about"]') as HTMLButtonElement).click();
    expect(window.location.hash).toBe('#tab-settings/update-settings');

    (document.querySelector('[data-user-menu-action="help"]') as HTMLButtonElement).click();
    (document.querySelector('[data-user-menu-action="github"]') as HTMLButtonElement).click();
    (document.querySelector('[data-user-menu-action="telegram"]') as HTMLButtonElement).click();

    expect(window.open).toHaveBeenNthCalledWith(1, 'https://docs.we-together.club/', '_blank', 'noopener,noreferrer');
    expect(window.open).toHaveBeenNthCalledWith(2, 'https://github.com/JavdBviewed/JavdBviewed', '_blank', 'noopener,noreferrer');
    expect(window.open).toHaveBeenNthCalledWith(3, 'https://t.me/javdbviewed', '_blank', 'noopener,noreferrer');
  });

  it('解析 115 网盘登录状态：已登录 / 未登录 / 未启用 / 凭据过期 / 接口频繁', async () => {
    const { resolveDrive115MenuStatus } = await import('../../apps/extension/src/dashboard/userMenu');
    expect(resolveDrive115MenuStatus({ enabled: false })).toBe('disabled');
    expect(resolveDrive115MenuStatus({ enabled: true })).toBe('logged_out');
    expect(resolveDrive115MenuStatus({ enabled: true, v2UserInfo: { uid: 1 } })).toBe('logged_in');
    expect(resolveDrive115MenuStatus({ enabled: true, v2RefreshTokenStatus: 'expired', v2UserInfo: { uid: 1 } })).toBe('expired');
    expect(resolveDrive115MenuStatus({ enabled: true, v2UserInfoExpired: true, v2UserInfo: { uid: 1 } })).toBe('expired');
    expect(resolveDrive115MenuStatus({ enabled: true, v2AccessTokenStatus: 'rate_limited', v2UserInfo: { uid: 1 } })).toBe('rate_limited');
  });

  it('点击 115 行前往 115 设置并关闭菜单', async () => {
    const { initDashboardUserMenu } = await import('../../apps/extension/src/dashboard/userMenu');
    initDashboardUserMenu();
    await flush();
    const trigger = document.getElementById('dashboard-user-menu-trigger') as HTMLButtonElement;
    const popover = document.getElementById('dashboard-user-menu-popover') as HTMLElement;
    const driveRow = document.getElementById('dashboard-user-menu-drive') as HTMLButtonElement;
    trigger.click();
    expect(driveRow.tagName).toBe('BUTTON');
    driveRow.click();
    expect(window.location.hash).toBe('#tab-settings/drive-settings/115');
    expect(popover.hidden).toBe(true);
  });

  it('115 设置入口只保留 115 状态行一处，底部快捷区不再重复', async () => {
    const { initDashboardUserMenu } = await import('../../apps/extension/src/dashboard/userMenu');
    initDashboardUserMenu();
    await flush();
    const entries = document.querySelectorAll('[data-user-menu-action="drive115"]');
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe('dashboard-user-menu-drive');
    expect(document.querySelector('.dashboard-user-menu-actions')?.textContent).not.toContain('115 设置');
  });
});
