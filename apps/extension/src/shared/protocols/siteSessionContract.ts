/**
 * @file siteSessionContract.ts
 * @description 站点会话凭据的跨仓契约：项类别与派生盐都由站点名派生，不再写死某一个站点
 * @module shared/protocols
 *
 * 契约（与 Cloud 侧同一份口径）：
 * - vault 项 kind = `<siteId>-session` ⇒ `javdb` → `javdb-session`（与生产现值逐字一致，不改名不迁移）
 * - 派生盐 = `<siteId>-session-v1` ⇒ `javdb` → `javdb-session-v1`（保持不变）
 * - payload 形状不变：`{ cookies: { 名: 值 }, obtainedAt: Unix 毫秒 }`
 *
 * 加密参数仍是既有锁值（PBKDF2-HMAC-SHA512 / 210000 轮 / 32B 密钥 / AES-256-GCM / 12B nonce），
 * 只有 kind 与 salt 的来历从"各处写字面量"改成"由站点名派生"。
 */

/** 站点标识：值就是站点注册表里的站点名（如 'javdb'、'stripchat'）。 */
export type SessionSiteId = string;

/** 契约后缀：vault 项类别。 */
export const SESSION_KIND_SUFFIX = '-session';
/** 契约后缀：派生盐。 */
export const SESSION_SALT_SUFFIX = '-session-v1';

/** 站点名是否可作为会话凭据的归属（只允许注册表里那种小写字母/数字/连字符）。 */
export function isUsableSessionSiteId(siteId: unknown): siteId is SessionSiteId {
  return typeof siteId === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(siteId);
}

/** vault 项类别：`<siteId>-session`。站点名不合法时返回空串，调用方据此跳过。 */
export function siteSessionKind(siteId: unknown): string {
  return isUsableSessionSiteId(siteId) ? `${siteId}${SESSION_KIND_SUFFIX}` : '';
}

/** vault 项 id：与 kind 同值（沿用生产现存的 javdb-session 写法）。 */
export function siteSessionItemId(siteId: unknown): string {
  return siteSessionKind(siteId);
}

/** 派生盐：`<siteId>-session-v1`。站点名不合法时返回空串，调用方据此跳过。 */
export function siteSessionSalt(siteId: unknown): string {
  return isUsableSessionSiteId(siteId) ? `${siteId}${SESSION_SALT_SUFFIX}` : '';
}

/** 某个 vault 项类别是否属于"站点会话"这一类（用于列表侧归类，不看内容）。 */
export function isSiteSessionKind(kind: unknown): boolean {
  return typeof kind === 'string'
    && kind.endsWith(SESSION_KIND_SUFFIX)
    && isUsableSessionSiteId(kind.slice(0, -SESSION_KIND_SUFFIX.length));
}

/** 从 vault 项类别反推站点名；不是站点会话类别时返回空串。 */
export function siteIdFromSessionKind(kind: unknown): string {
  if (!isSiteSessionKind(kind)) return '';
  return String(kind).slice(0, -SESSION_KIND_SUFFIX.length);
}
