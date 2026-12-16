/**
 * @file messageCenterBell.ts
 * @description 顶栏铃铛 + 未读角标（99+ 上限），点击弹出消息面板
 * @module features/messageCenter
 */
import { formatBadgeText } from '../domain/messageQueries';
import type { MessageCenterSnapshot } from '../domain/types';
import { loadMessageCenterSnapshot, refreshMessageCenter } from '../application/messageCenterState';
import { subscribeMessageCenterStorage } from '../application/messageCenterStorage';
import {
  createMessageCenterPanel,
  type MessageCenterPanelController,
} from './messageCenterPanel';
import { ensureMessageCenterStyles } from './messageCenterStyles';

export const MESSAGE_CENTER_BELL_ID = 'jdb-msgc-bell';

export interface MessageCenterBellOptions {
  /** 挂载宿主，默认 `.topbar-right` */
  host?: HTMLElement | null;
}

export interface MessageCenterBellHandle {
  destroy(): void;
  refresh(): Promise<void>;
}

/**
 * 挂到 dashboard 顶栏右侧（与主题切换器同一种做法：插在 `#dashboard-user-menu-root` 之前）。
 * 页面打开时先出本地快照，再拉一次最新；之后只在打开面板时刷新，不设定时器。
 */
export async function mountMessageCenterBell(
  options: MessageCenterBellOptions = {},
): Promise<MessageCenterBellHandle | null> {
  ensureMessageCenterStyles();

  if (document.getElementById(MESSAGE_CENTER_BELL_ID)) return null;

  const host = options.host ?? document.querySelector<HTMLElement>('.topbar-right');
  if (!host) return null;

  const bell = document.createElement('button');
  bell.id = MESSAGE_CENTER_BELL_ID;
  bell.type = 'button';
  bell.className = 'jdb-msgc-bell';
  bell.setAttribute('aria-label', '消息');
  bell.setAttribute('aria-haspopup', 'dialog');
  bell.setAttribute('aria-expanded', 'false');
  bell.setAttribute('aria-controls', 'jdb-msgc-panel');
  bell.setAttribute('data-msgc-bell', '');

  const icon = document.createElement('i');
  icon.className = 'fas fa-bell';
  icon.setAttribute('aria-hidden', 'true');
  bell.appendChild(icon);

  const badge = document.createElement('span');
  badge.className = 'jdb-msgc-badge';
  badge.setAttribute('data-msgc-badge', '');
  badge.hidden = true;
  bell.appendChild(badge);

  const menuRoot = document.getElementById('dashboard-user-menu-root');
  if (menuRoot && menuRoot.parentElement === host) {
    host.insertBefore(bell, menuRoot);
  } else {
    host.appendChild(bell);
  }

  const updateBadge = (snapshot: MessageCenterSnapshot): void => {
    const unread = snapshot.unread.total;
    const text = formatBadgeText(unread);
    badge.textContent = text;
    badge.hidden = !text;
    bell.setAttribute('data-msgc-unread-count', String(unread));
    bell.setAttribute('aria-label', unread > 0 ? `消息，${unread} 条未读` : '消息');
  };

  const panel: MessageCenterPanelController = createMessageCenterPanel({
    anchor: bell,
    onSnapshot: updateBadge,
    onOpenChange: (open) => {
      bell.setAttribute('aria-expanded', String(open));
    },
  });

  const onBellClick = (): void => {
    panel.toggle();
  };
  bell.addEventListener('click', onBellClick);

  // 先出本地快照（有缓存就立刻有角标），再拉一次最新（失败不影响页面）
  try {
    updateBadge(await loadMessageCenterSnapshot());
  } catch {
    // 本地读取异常不阻塞顶栏
  }

  const refreshOnce = async (): Promise<void> => {
    try {
      updateBadge(await refreshMessageCenter());
    } catch {
      // 拉取失败保持上一次角标
    }
  };
  void refreshOnce();

  // 其他标签页改了已读/删除/缓存：只重读本地快照，不联网。
  // 面板打开时原地换快照重绘列表，关着就只更新角标。
  let destroyed = false;
  let storageReloading = false;
  let storageReloadPending = false;

  const reloadFromStorage = async (): Promise<void> => {
    if (destroyed) return;
    if (storageReloading) {
      // 一次重读期间又来变更：合并成最后一轮，保证读到最新值
      storageReloadPending = true;
      return;
    }
    storageReloading = true;
    try {
      const snapshot = await loadMessageCenterSnapshot();
      if (destroyed) return;
      updateBadge(snapshot);
      // 面板关着时也会收到：内部只在面板或全部消息页打开时才重绘
      panel.applySnapshot(snapshot);
    } catch {
      // 本地读取异常时保持上一次角标与列表
    } finally {
      storageReloading = false;
      if (storageReloadPending && !destroyed) {
        storageReloadPending = false;
        void reloadFromStorage();
      }
    }
  };

  const unsubscribeStorage = subscribeMessageCenterStorage(() => {
    void reloadFromStorage();
  });

  return {
    destroy: () => {
      destroyed = true;
      unsubscribeStorage();
      bell.removeEventListener('click', onBellClick);
      panel.destroy();
      bell.remove();
    },
    refresh: refreshOnce,
  };
}
