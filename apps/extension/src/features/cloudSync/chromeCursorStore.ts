/**
 * @file chromeCursorStore.ts
 * @description Cloud 同步游标持久化（本机 local-only），带云端账号归属戳
 * @module features/cloudSync
 *
 * 归属戳存在的理由（与 saveCloudSettings 的地址/账号变更清游标互补）：
 * 同一 baseUrl + 同一登录名，服务端换库（重装、迁移、新建实例）后 userId 会变，
 * 而旧游标对新库毫无意义——`pullLocked` 的 next 只增不减，客户端报着旧 seq
 * 就永远拿不到新库的低 seq 行（2026-11 那次「云与扩展数据不一致」的机制之一）。
 * 地址/账号文本变更已由 saveCloudSettings 清游标覆盖，此处补的是「文本没变但库变了」。
 */
import type { CursorStore } from '@javdb/sync-client';
import type { SyncCursorMap } from '@javdb/sync-protocol';

export const CLOUD_CURSORS_STORAGE_KEY = 'cloud_sync_cursors_v1';

/**
 * 信封版本标记。用它区分裸表：游标表的正常键是同步类型名（video/new_work/…）。
 * 注意降级场景——不认识信封的旧版本会把整个对象当游标表读写，`__cv` 会以数字项
 * 形式活下来并被写回（2026-11-25 真容器实测），所以 normalizeCursors 必须显式排除它。
 */
const CURSOR_ENVELOPE_MARKER = '__cv';
interface CloudCursorEnvelope {
  __cv: 1;
  userId: string;
  cursors: SyncCursorMap;
}

/**
 * 本轮同步对应的云端账号 id（来自 session.userId）。
 * null = 归属未知（未登录路径、单测、历史调用方）：此时读写都退化为旧版裸表行为，零语义变化。
 */
let currentCloudUserId: string | null = null;

export function setCloudCursorOwner(userId?: string | null): void {
  currentCloudUserId = typeof userId === 'string' && userId ? userId : null;
}

export function getCloudCursorOwner(): string | null {
  return currentCloudUserId;
}

function normalizeCursors(input: Record<string, unknown>): SyncCursorMap {
  const out: SyncCursorMap = {};
  for (const [key, value] of Object.entries(input)) {
    // `__cv` 是信封版本标记，不是同步类型名：降级到不认识信封的线上版本后，
    // 它会被当普通数字项留在扁平表里写回来，不过滤就会被当成一条游标（见用例）。
    if (key === CURSOR_ENVELOPE_MARKER) continue;
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

function unwrap(raw: unknown): { cursors: SyncCursorMap; ownerUserId: string | null } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { cursors: {}, ownerUserId: null };
  const rec = raw as Record<string, unknown>;
  if (rec.__cv === 1 && rec.cursors && typeof rec.cursors === 'object' && !Array.isArray(rec.cursors)) {
    const cursors = normalizeCursors(rec.cursors as Record<string, unknown>);
    return { cursors, ownerUserId: typeof rec.userId === 'string' && rec.userId ? rec.userId : null };
  }
  // 旧裸表：归属未知，首次带 owner 的写入会把它收编进信封
  return { cursors: normalizeCursors(rec), ownerUserId: null };
}

/** 生成待写入的值：已知 owner 走信封，未知 owner 保持旧裸表形态 */
export function serializeCloudCursors(cursors: SyncCursorMap, userId?: string | null): CloudCursorEnvelope | SyncCursorMap {
  const owner = typeof userId === 'string' && userId ? userId : currentCloudUserId;
  const clean = normalizeCursors(cursors as Record<string, unknown>);
  return owner ? { __cv: 1, userId: owner, cursors: clean } : clean;
}

function readStoredRaw(): Promise<unknown> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([CLOUD_CURSORS_STORAGE_KEY], (res) => {
        resolve(res?.[CLOUD_CURSORS_STORAGE_KEY]);
      });
    } catch {
      resolve(undefined);
    }
  });
}

/**
 * 写入时应使用的归属：优先本轮会话的 userId；未知时沿用库里已有归属，
 * 避免媒体索引等旁路写入把信封降级成裸表（丢了归属就等于回到旧缺陷）。
 */
export async function getEffectiveCloudCursorOwner(): Promise<string | null> {
  if (currentCloudUserId) return currentCloudUserId;
  return unwrap(await readStoredRaw()).ownerUserId;
}

/** 面板用的只读对账读数（不改任何状态，绝不进同步链路） */
export interface CloudCursorReadout {
  /** absent＝库里没有这个键；flat＝旧裸表（含被降级版本写回的形态）；envelope＝带归属戳 */
  shape: 'absent' | 'flat' | 'envelope';
  /** 库里记录的云端账号 id；flat/absent 为 null */
  ownerUserId: string | null;
  /** 本轮同步已知的云端账号 id（仅 SW 上下文有值；页面上下文为 null） */
  sessionUserId: string | null;
  /** null＝无从判断；false＝游标属于别的云端账号，按空处理（换库场景） */
  ownerMatchesSession: boolean | null;
  /** 游标内容（已剔除 `__cv` 等非法键） */
  cursors: SyncCursorMap;
  /** flat 形态里是否残留信封标记——那是被旧版本读写过的证据 */
  hasStrayMarker: boolean;
}

export async function peekCloudCursorState(): Promise<CloudCursorReadout> {
  const raw = await readStoredRaw();
  let shape: CloudCursorReadout['shape'] = 'absent';
  let ownerUserId: string | null = null;
  let hasStrayMarker = false;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.__cv === 1 && rec.cursors && typeof rec.cursors === 'object' && !Array.isArray(rec.cursors)) {
      shape = 'envelope';
      ownerUserId = typeof rec.userId === 'string' && rec.userId ? rec.userId : null;
    } else {
      shape = 'flat';
      hasStrayMarker = Object.prototype.hasOwnProperty.call(rec, CURSOR_ENVELOPE_MARKER);
    }
  }
  const { cursors } = unwrap(raw);
  const ownerMatchesSession =
    currentCloudUserId && ownerUserId ? currentCloudUserId === ownerUserId : null;
  return { shape, ownerUserId, sessionUserId: currentCloudUserId, ownerMatchesSession, cursors, hasStrayMarker };
}

/** 读取当前账号视角下的有效游标（归属不符按空处理） */
export async function readCloudCursors(): Promise<SyncCursorMap> {
  const { cursors, ownerUserId } = unwrap(await readStoredRaw());
  if (currentCloudUserId && ownerUserId && ownerUserId !== currentCloudUserId) return {};
  return cursors;
}

export async function writeCloudCursors(cursors: SyncCursorMap): Promise<void> {
  const owner = await getEffectiveCloudCursorOwner();
  await new Promise<void>((resolve) => {
    try {
      chrome.storage.local.set(
        { [CLOUD_CURSORS_STORAGE_KEY]: serializeCloudCursors(cursors, owner) },
        () => resolve(),
      );
    } catch {
      resolve();
    }
  });
}

export function createChromeCursorStore(): CursorStore {
  return {
    async get() {
      return readCloudCursors();
    },
    async set(cursors) {
      await writeCloudCursors(cursors);
    },
  };
}

/**
 * 显式清空全部类型同步游标（配合全量重拉使用）。
 * 删除游标键后下一次同步按 0 处理游标，Cloud 将重新下发全部历史条目；
 * 仅限用户手动触发的恢复入口调用，严禁进入任何自动/定时链路。
 */
export async function clearCloudSyncCursors(): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      chrome.storage.local.remove([CLOUD_CURSORS_STORAGE_KEY], () => resolve());
    });
  } catch {
    // ignore storage unavailability
  }
}
