/**
 * @file streamerDetailView.ts
 * @description 主播资料视图：只给头像、当前 ID、历史 ID、平台、主页和关注状态
 * @module dashboard/tabs/actors
 *
 * 直播平台没有影片、没有导演、没有增强信息，这些一块都不出现在这里。
 */
import type { ActorIdentity, ActorRecord } from '../../../types';
import { actorSourceLabel, findActorIdentity } from '../../../features/actors';

export interface StreamerFormerName {
  name: string;
  /** 历史名各自的确切确认时间页面没存（只存最近一次），列表统一显示这条身份的确认时间 */
  confirmedAt: number;
}

export interface StreamerDetailSections {
  /** 展示名（当前 ID） */
  displayName: string;
  /** 内部编号：改名换平台都不变，界面说"这是我们库里的编号" */
  internalId: string;
  /** 平台显示名，例如 StripChat */
  platformLabel: string;
  /** 平台标识 */
  siteId: string;
  /** 当前 ID（平台此刻能访问到的那个用户名） */
  currentId: string;
  /** 历史 ID 列表 */
  formerNames: StreamerFormerName[];
  /** 主页 */
  homeUrl: string;
  /** 头像 */
  avatarUrl: string;
  /** 关注状态文案 */
  followText: string;
  /** 是否关注（界面按此决定星标） */
  followed: boolean;
  /** 最近一次平台确认时间；没有则 0 */
  lastConfirmedAt: number;
}

function formatConfirmedDate(confirmedAt: number): string {
  if (!confirmedAt) return '';
  return new Date(confirmedAt).toLocaleDateString();
}

/** 时间戳转成界面能读的日期文本；没有值给"未确认"。 */
export function formatStreamerConfirmTime(confirmedAt: number): string {
  return confirmedAt ? formatConfirmedDate(confirmedAt) : '未确认';
}

/**
 * 从演员记录取出主播资料。没有任何平台身份时按记录本身兜底，
 * 界面仍只显示这些字段——不去凑作品数、也不显示导演。
 */
export function buildStreamerDetail(actor: ActorRecord, siteId?: string): StreamerDetailSections {
  const identity: ActorIdentity | undefined = siteId
    ? findActorIdentity(actor, siteId)
    : (actor.identities ?? [])[0];
  const followed = actor.favorited !== false;
  const fallbackPlatform = actorSourceLabel(actor.source);

  return {
    displayName: identity?.current || actor.name,
    internalId: actor.id,
    platformLabel: identity?.siteId ? actorSourceLabel(identity.siteId) : fallbackPlatform,
    siteId: identity?.siteId ?? String(actor.source ?? ''),
    currentId: identity?.current || actor.name,
    formerNames: (identity?.former ?? []).map(name => ({
      name,
      confirmedAt: identity?.confirmedAt ?? 0,
    })),
    homeUrl: identity?.currentUrl || actor.profileUrl || '',
    avatarUrl: actor.avatarUrl ?? '',
    followText: followed ? '已关注' : '未关注',
    followed,
    lastConfirmedAt: identity?.confirmedAt ?? 0,
  };
}

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 资料区里的历史 ID 一行行列出来，每个都带确认时间。
 * 没有历史 ID 时给一句大白话说明，不留空块。
 */
export function buildStreamerFormerNamesHtml(detail: StreamerDetailSections): string {
  if (detail.formerNames.length === 0) {
    return '<p class="streamer-former-empty">还没有换过 ID。</p>';
  }
  const rows = detail.formerNames.map(former => `
            <li class="streamer-former-item">
                <span class="streamer-former-name">${escapeHtml(former.name)}</span>
                <span class="streamer-former-time">${formatStreamerConfirmTime(former.confirmedAt)} 确认</span>
            </li>`).join('');
  return `<ul class="streamer-former-list">${rows}</ul>`;
}

/** 主播资料整块内容（供详情面板插入）。 */
export function buildStreamerDetailHtml(actor: ActorRecord, siteId?: string): string {
  const detail = buildStreamerDetail(actor, siteId);
  const avatarHtml = detail.avatarUrl
    ? `<img class="streamer-avatar" src="${escapeHtml(detail.avatarUrl)}" alt="${escapeHtml(detail.displayName)} 的头像">`
    : '<div class="streamer-avatar streamer-avatar-empty">无头像</div>';
  const homeHtml = detail.homeUrl
    ? `<a class="streamer-home-link" href="${escapeHtml(detail.homeUrl)}" target="_blank" rel="noreferrer">打开主页</a>`
    : '<span class="streamer-home-missing">还没有主页地址</span>';

  return `
        <div class="streamer-detail" data-actor-id="${escapeHtml(detail.internalId)}">
            ${avatarHtml}
            <div class="streamer-detail-main">
                <div class="streamer-row"><span class="streamer-label">当前 ID</span><span class="streamer-value">${escapeHtml(detail.currentId)}</span></div>
                <div class="streamer-row"><span class="streamer-label">平台</span><span class="streamer-value">${escapeHtml(detail.platformLabel)}</span></div>
                <div class="streamer-row"><span class="streamer-label">关注状态</span><span class="streamer-value">${escapeHtml(detail.followText)}</span></div>
                <div class="streamer-row"><span class="streamer-label">主页</span><span class="streamer-value">${homeHtml}</span></div>
                <div class="streamer-former-block">
                    <span class="streamer-label">历史 ID</span>
                    ${buildStreamerFormerNamesHtml(detail)}
                </div>
            </div>
    </div>
    `;
}

/**
 * 资料弹窗外壳：复用演员库里"查看资料"这一条入口，但内容只有上面这些字段。
 * 没有作品区、没有增强信息、没有导演。
 */
export function buildStreamerDetailModalHtml(actor: ActorRecord): string {
    const detail = buildStreamerDetail(actor);
    return `
        <div class="streamer-detail-modal" data-actor-id="${escapeHtml(detail.internalId)}">
            <div class="streamer-detail-modal-header">
                <h3>${escapeHtml(detail.platformLabel)} 主播 · ${escapeHtml(detail.displayName)}</h3>
                <button type="button" class="streamer-detail-close" title="关闭">×</button>
            </div>
            ${buildStreamerDetailHtml(actor)}
        </div>
    `;
}

/** 渲染并挂上关闭事件；返回清理函数。 */
export function showStreamerDetailModal(
    actor: ActorRecord,
    host: HTMLElement = document.body,
    doc: Document = document,
): () => void {
    const panel = doc.createElement('div');
    panel.innerHTML = buildStreamerDetailModalHtml(actor);
    const root = panel.firstElementChild as HTMLElement | null;
    if (!root) return () => {};
    host.appendChild(root);

    const close = () => {
        if (root.parentElement) root.parentElement.removeChild(root);
    };
    root.querySelector('.streamer-detail-close')?.addEventListener('click', close);
    return close;
}
