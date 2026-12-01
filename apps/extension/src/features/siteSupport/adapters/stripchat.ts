/**
 * @file stripchat.ts
 * @description StripChat 站点登记：主机族判定与规范站点名（不做内容脚本页快照适配）
 * @module features/siteSupport/adapters
 *
 * 站点标识就是站点名 `stripchat`（用户的口径：适配器以站点名称为主）。
 * 这个站没有影片、没有新作品、没有增强信息——只有主播账号（当前 ID / 历史 ID / 头像），
 * 因此不注册进 `SITE_LINE_TYPES`（线路管理是给影片站换域名用的），也不进内容页快照管线；
 * 它在 `SITE_DATA_KINDS` 表登记为空集，三条 JavDB 资料流程按"没有这类数据"自然绕开。
 */
import type { SiteId } from '../domain/types';

/** 站点标识（演员记录 source、身份 siteId、会话凭据派生都用这一个值）。 */
export const STRIPCHAT_SITE_ID: SiteId = 'stripchat';

/**
 * 主机族：stripchat.com 与其任意级子域（关注页观测在语言子域上，如 zh. 前缀）。
 * 只允许 https；仿冒写法（evilstripchat.com、stripchat.com.evil.io）必须挡住。
 */
export function isStripchatHost(host: string | undefined | null): boolean {
  if (typeof host !== 'string' || !host) return false;
  const normalized = host.trim().toLowerCase().replace(/:\d+$/, '');
  // 前导点是非法主机写法；evilstripchat.com / stripchat.com.evil.io 靠"整段相等或以点分隔的后缀"挡掉
  if (normalized.startsWith('.')) return false;
  return normalized === 'stripchat.com' || (normalized.endsWith('.stripchat.com') && normalized.length > 'stripchat.com'.length);
}

/** URL 是否可作为关注页采集的目标（https + 主机族，缺一不收）。 */
export function isStripchatPageUrl(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && isStripchatHost(url.hostname);
  } catch {
    return false;
  }
}

/**
 * 规范 origin：头像/主页相对路径回填绝对地址时用它，保证入库的是平台主域而不是当次的语言子域。
 */
export const STRIPCHAT_CANONICAL_ORIGIN = 'https://www.stripchat.com';
