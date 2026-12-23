const HELP_URL = 'https://docs.we-together.club/';
const GITHUB_URL = 'https://github.com/JavdBviewed/JavdBviewed';
const TELEGRAM_URL = 'https://t.me/javdbviewed';
const SYNC_HASH = '#tab-tasks-sync';

const MENU_SITES = [
  { id: 'javdb', name: 'JavDB', letter: 'J', bg: '#DBEAFE', fg: '#1D4ED8' },
  { id: 'javbus', name: 'JavBus', letter: 'B', bg: '#DCFCE7', fg: '#15803D' },
  { id: 'missav', name: 'MissAV', letter: 'M', bg: '#FFEDD5', fg: '#C2410C' },
  { id: 'stripchat', name: 'StripChat', letter: 'S', bg: '#F3E8FF', fg: '#7C3AED' },
] as const;

/** 115 网盘不是站点，不参与 MENU_SITES 的「x / 4 生效」统计；单独展示自己的登录状态。 */
export type Drive115MenuStatus = 'logged_in' | 'logged_out' | 'disabled' | 'expired' | 'rate_limited';

const DRIVE115_STATUS_META: Record<Drive115MenuStatus, { text: string; active: boolean }> = {
  logged_in: { text: '已登录', active: true },
  logged_out: { text: '未登录', active: false },
  disabled: { text: '未启用', active: false },
  expired: { text: '凭据过期', active: false },
  rate_limited: { text: '接口频繁', active: false },
};

const DRIVE115_STATUS_TITLE: Record<Drive115MenuStatus, string> = {
  logged_in: '115 网盘：已登录，点击前往 115 设置',
  logged_out: '115 网盘：未登录，点击前往 115 设置',
  disabled: '115 网盘：未启用，点击前往 115 设置',
  expired: '115 网盘：凭据过期，点击前往 115 设置重新授权',
  rate_limited: '115 网盘：接口频繁，稍后再试；点击前往 115 设置',
};

export function resolveDrive115MenuStatus(
  drive:
    | {
      enabled?: boolean;
      v2RefreshTokenStatus?: string;
      v2AccessTokenStatus?: string;
      v2UserInfo?: Record<string, unknown> | null;
      v2UserInfoExpired?: boolean;
    }
    | null
    | undefined,
): Drive115MenuStatus {
  if (!drive || drive.enabled !== true) return 'disabled';
  if (
    drive.v2RefreshTokenStatus === 'expired'
    || drive.v2RefreshTokenStatus === 'invalid'
    || drive.v2UserInfoExpired === true
  ) {
    return 'expired';
  }
  if (drive.v2AccessTokenStatus === 'rate_limited') return 'rate_limited';
  const cached = drive.v2UserInfo;
  if (cached && Object.keys(cached).length > 0) return 'logged_in';
  return 'logged_out';
}

let boundRoot: HTMLElement | null = null;
let cleanupMenuEvents: (() => void) | null = null;
let siteStatuses: Record<string, boolean> = {};
let drive115Status: Drive115MenuStatus = 'logged_out';
let refreshToken = 0;
let presenceBound = false;

export function initDashboardUserMenu(): void {
  const root = document.getElementById('dashboard-user-menu-root');
  if (!root) return;
  if (boundRoot === root && root.dataset.userMenuInitialized === 'true') return;

  cleanupMenuEvents?.();
  cleanupMenuEvents = null;
  if (boundRoot) {
    delete boundRoot.dataset.userMenuInitialized;
  }

  root.innerHTML = `
    <div class="dashboard-user-menu" data-open="false">
      <button id="dashboard-user-menu-trigger" class="dashboard-user-menu-trigger" type="button" aria-haspopup="menu" aria-expanded="false" title="站点登录态：未登录">
        <span class="dashboard-user-menu-avatar" aria-hidden="true"><i class="fas fa-user-circle"></i></span>
        <span id="dashboard-user-menu-name" class="dashboard-user-menu-name">未登录</span>
        <span class="dashboard-user-menu-caret" aria-hidden="true"><i class="fas fa-chevron-down"></i></span>
      </button>
      <div id="dashboard-user-menu-popover" class="dashboard-user-menu-popover" role="menu" aria-labelledby="dashboard-user-menu-trigger" hidden>
        <div class="dashboard-user-menu-scroll">
          <div class="dashboard-user-menu-sites">
            <div class="dashboard-user-menu-sites-head">
              <span>站点登录态</span>
              <span id="dashboard-user-menu-sites-summary" class="dashboard-user-menu-sites-summary">0 / ${MENU_SITES.length} 生效</span>
            </div>
            <div id="dashboard-user-menu-site-list" class="dashboard-user-menu-site-list">
              ${MENU_SITES.map(site => `
                <div class="dashboard-user-menu-site" data-site-id="${site.id}" data-active="false">
                  <span class="dashboard-user-menu-site-badge" style="background:${site.bg};color:${site.fg}">${site.letter}</span>
                  <span class="dashboard-user-menu-site-name">${site.name}</span>
                  <span class="dashboard-user-menu-site-state"><span class="dot"></span>未生效</span>
                </div>
              `).join('')}
            </div>
            <div class="dashboard-user-menu-divider" aria-hidden="true"></div>
            <button type="button" class="dashboard-user-menu-drive" id="dashboard-user-menu-drive" data-active="false" data-status="logged_out" data-user-menu-action="drive115" title="115 网盘：未登录，点击前往 115 设置">
              <span class="dashboard-user-menu-site-badge" style="background:#E0F2FE;color:#0369A1;font-size:9.5px;">115</span>
              <span class="dashboard-user-menu-site-name">115 网盘</span>
              <span class="dashboard-user-menu-site-state"><span class="dot"></span>未登录</span>
            </button>
          </div>
          <button id="dashboard-user-menu-sync-btn" type="button" class="dashboard-user-menu-sync-btn" data-user-menu-action="sync">去数据同步登录站点 ›</button>
          <div class="dashboard-user-menu-actions" aria-label="快捷入口">
            <button type="button" class="dashboard-user-menu-action" data-user-menu-action="settings">
              <i class="fas fa-cog"></i><span>设置中心</span>
            </button>
            <button type="button" class="dashboard-user-menu-action" data-user-menu-action="drive115">
              <img src="../assets/115-logo.svg" alt="" /><span>115 设置</span>
            </button>
            <button type="button" class="dashboard-user-menu-action" data-user-menu-action="about">
              <i class="fas fa-code-branch"></i><span>版本与关于</span>
            </button>
            <button type="button" class="dashboard-user-menu-action" data-user-menu-action="help">
              <i class="fas fa-question-circle"></i><span>帮助文档</span>
            </button>
          </div>
          <div class="dashboard-user-menu-links" aria-label="项目链接">
            <button type="button" class="dashboard-user-menu-link" data-user-menu-action="github" title="打开 GitHub 项目">
              <i class="fab fa-github"></i><span>GitHub</span>
            </button>
            <button type="button" class="dashboard-user-menu-link" data-user-menu-action="telegram" title="加入 Telegram 群组">
              <i class="fab fa-telegram"></i><span>Telegram</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  cleanupMenuEvents = bindMenuEvents(root);
  root.dataset.userMenuInitialized = 'true';
  boundRoot = root;
  applySiteStatuses();
  void refreshSiteStatuses();
  bindPresenceChanges();
}

function bindPresenceChanges(): void {
  if (presenceBound) return;
  const cookies = (globalThis as unknown as { chrome?: { cookies?: { onChanged?: { addListener?: (cb: () => void) => void } } } }).chrome?.cookies;
  if (!cookies?.onChanged?.addListener) return;
  presenceBound = true;
  try {
    cookies.onChanged.addListener(() => {
      if (!boundRoot) return;
      void refreshSiteStatuses();
    });
  } catch {
    presenceBound = false;
  }
}

async function refreshSiteStatuses(): Promise<void> {
  const token = ++refreshToken;
  try {
    const vault = await import('../../features/cloudSync/siteSessionVault');
    const now = Date.now();
    const entries = await Promise.all(MENU_SITES.map(async (site) => {
      try {
        const found = await vault.readLocalSiteSessionPresence(site.id);
        const active = Boolean(found.checkable && found.present && (found.expiresAt == null || found.expiresAt > now));
        return [site.id, active] as const;
      } catch {
        return [site.id, false] as const;
      }
    }));
    if (token !== refreshToken) return;
    siteStatuses = Object.fromEntries(entries);
    applySiteStatuses();
    try {
      const [{ getSettings }, runtime] = await Promise.all([
        import('../../utils/storage'),
        import('../../features/drive115/app/runtime'),
      ]);
      const settings = await getSettings();
      const drive = runtime.normalizeDrive115Settings((settings as { drive115?: unknown })?.drive115 || {});
      drive115Status = resolveDrive115MenuStatus(drive);
    } catch {
      drive115Status = 'logged_out';
    }
    if (token !== refreshToken) return;
    applySiteStatuses();
  } catch {
    // 读不到登录态时保持“未生效”，不阻断菜单其它入口。
  }
}

function applySiteStatuses(): void {
  const activeCount = MENU_SITES.filter(site => siteStatuses[site.id]).length;
  const label = activeCount === 0 ? '未登录' : `已登录 ${activeCount}/${MENU_SITES.length}`;
  const nameEl = document.getElementById('dashboard-user-menu-name');
  if (nameEl) nameEl.textContent = label;
  const trigger = document.getElementById('dashboard-user-menu-trigger');
  if (trigger) {
    trigger.title = `站点登录态：${label}`;
    trigger.dataset.loggedIn = activeCount > 0 ? 'true' : 'false';
  }
  const summary = document.getElementById('dashboard-user-menu-sites-summary');
  if (summary) summary.textContent = `${activeCount} / ${MENU_SITES.length} 生效`;
  const driveRow = document.getElementById('dashboard-user-menu-drive');
  if (driveRow) {
    const meta = DRIVE115_STATUS_META[drive115Status];
    driveRow.dataset.status = drive115Status;
    driveRow.dataset.active = meta.active ? 'true' : 'false';
    driveRow.title = DRIVE115_STATUS_TITLE[drive115Status];
    const state = driveRow.querySelector<HTMLElement>('.dashboard-user-menu-site-state');
    if (state) state.innerHTML = `<span class="dot"></span>${meta.text}`;
  }
  const list = document.getElementById('dashboard-user-menu-site-list');
  if (!list) return;
  for (const site of MENU_SITES) {
    const row = list.querySelector<HTMLElement>(`[data-site-id="${site.id}"]`);
    if (!row) continue;
    const active = Boolean(siteStatuses[site.id]);
    row.dataset.active = active ? 'true' : 'false';
    const state = row.querySelector<HTMLElement>('.dashboard-user-menu-site-state');
    if (state) state.innerHTML = `<span class="dot"></span>${active ? '生效' : '未生效'}`;
  }
}

function bindMenuEvents(root: HTMLElement): () => void {
  const host = root.querySelector<HTMLElement>('.dashboard-user-menu');
  const trigger = root.querySelector<HTMLButtonElement>('#dashboard-user-menu-trigger');
  const popover = root.querySelector<HTMLElement>('#dashboard-user-menu-popover');
  if (!host || !trigger || !popover) return () => {};

  const setOpen = (open: boolean) => {
    host.dataset.open = open ? 'true' : 'false';
    popover.hidden = !open;
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  const handleTriggerClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const opening = popover.hidden;
    setOpen(opening);
    if (opening) void refreshSiteStatuses();
  };

  const handleDocumentClick = (event: MouseEvent) => {
    const clickedInsideMenu = event.composedPath().includes(root);
    if (!clickedInsideMenu) {
      setOpen(false);
    }
  };

  const handleDocumentKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !popover.hidden) {
      setOpen(false);
      trigger.focus();
    }
  };

  const handleRootClick = (event: MouseEvent) => {
    event.stopPropagation();

    const actionElement = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-user-menu-action]');
    const action = actionElement?.dataset.userMenuAction;
    if (!action) return;

    if (action === 'sync') {
      window.location.hash = SYNC_HASH;
      setOpen(false);
      return;
    }
    if (action === 'settings') {
      window.location.hash = '#tab-settings';
      setOpen(false);
      return;
    }
    if (action === 'drive115') {
      window.location.hash = '#tab-settings/drive-settings/115';
      setOpen(false);
      return;
    }
    if (action === 'about') {
      window.location.hash = '#tab-settings/update-settings';
      setOpen(false);
      return;
    }
    if (action === 'help') {
      window.open(HELP_URL, '_blank', 'noopener,noreferrer');
      setOpen(false);
      return;
    }
    if (action === 'github') {
      window.open(GITHUB_URL, '_blank', 'noopener,noreferrer');
      setOpen(false);
      return;
    }
    if (action === 'telegram') {
      window.open(TELEGRAM_URL, '_blank', 'noopener,noreferrer');
      setOpen(false);
    }
  };

  trigger.addEventListener('click', handleTriggerClick);
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('keydown', handleDocumentKeydown);
  root.addEventListener('click', handleRootClick);

  return () => {
    trigger.removeEventListener('click', handleTriggerClick);
    document.removeEventListener('click', handleDocumentClick);
    document.removeEventListener('keydown', handleDocumentKeydown);
    root.removeEventListener('click', handleRootClick);
    refreshToken += 1;
  };
}
