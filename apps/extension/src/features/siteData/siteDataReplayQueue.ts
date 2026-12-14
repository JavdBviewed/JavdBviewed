/**
 * @file siteDataReplayQueue.ts
 * @description 冷窗口丢弃的「待补做」名单：站点作品状态在运行时上下文没建立时被丢弃的那些引用，
 * 记下来等下一个同步周期用**当前真值**补做（工单 2026-11-25-ticket-site-data-cold-window-drop §5 后半）。
 *
 * 为什么需要（实测前提）：
 *  - `activeContext` 是 service worker 内存态，只在同步周期跑成功之后置位；SW 冷启到首个周期、
 *    以及空闲休眠到下次闹钟（默认 15 分钟）之间发生的标记会整条被 `no-context` 丢弃，**永不补做**。
 *  - 焐热改造（`fc0c5a412`）只缩短窗口，不消除窗口；本模块负责补做。
 *
 * 语义口径（有意为之）：
 *  - 名单只存引用（siteId/kind/externalId）与登记时刻，**补做时重新读本机当前状态**——
 *    不是回放当时的旧值。多次来回切换会收敛成最后真值，天然幂等；
 *    本机已删除的行没有真值可补，直接丢弃不报错。
 *  - 上限 FIFO：超限时挤掉最早登记的（与 newWorkLocalDeletes 同一取向：宁可少补不做坏事）。
 *  - 存储不可用时退回内存，**行为退化但不能抛**——这是 fire-and-forget 写链上的旁路。
 *
 * 隐私：`externalId` 对 javdb/javbus 就是番号。它本来就作为本地数据存在站点库里；
 * **任何日志与播报只许出现条数，绝不允许出现本名单的内容**（同 siteDataDropCounters 的纪律）。
 *
 * 为什么落 `chrome.storage`（同 siteDataDropCounters 的教训）：内存态按 JS 上下文/模块实例隔离，
 * 真机曾出现「丢弃确实发生、周期也在跑、但一条 WARN 都没出」。优先 `session`（不落盘、浏览器重启即清），
 * 退 `local`，两者都不可用退内存。
 * @module features/siteData
 */
import type { SiteMovieRef } from '../../shared/protocols/siteMovie';

/** 共享存储键；值形如 `{ items: [{siteId,kind,externalId,at}] }`。 */
export const SITE_DATA_REPLAY_STORAGE_KEY = 'site_data_replay_v1';

/** 名单上限：超出挤掉最早登记的条目。 */
export const SITE_DATA_REPLAY_MAX_REFS = 500;

/** 订阅/发现写钩子在冷窗口丢弃时登记的补做目标；缺省=既有站点影片状态补做。 */
export type SiteDataReplayTarget = 'subscription' | 'discovery' | 'discovery-state';

export interface ReplayEntry { siteId: string; kind: string; externalId: string; at: number; target?: SiteDataReplayTarget }

/** 本上下文两份账：rows＝内存权威（记一下即可见），pending＝尚未合进共享存储的部分。 */
let rows: ReplayEntry[] = [];
let queue: Promise<void> = Promise.resolve();

function refKey(ref: { siteId: string; kind: string; externalId: string; target?: SiteDataReplayTarget }): string {
  return `${ref.target ? `${ref.target}\u0000` : ''}${ref.siteId}\u0000${ref.kind}\u0000${ref.externalId}`;
}

function storageArea(): { area: chrome.storage.StorageArea } | null {
  const chromeAny = (globalThis as { chrome?: any }).chrome;
  if (chromeAny?.storage?.session?.get && chromeAny?.storage?.session?.set) {
    return { area: chromeAny.storage.session };
  }
  if (chromeAny?.storage?.local?.get && chromeAny?.storage?.local?.set) {
    return { area: chromeAny.storage.local };
  }
  return null;
}

async function readStorage(): Promise<ReplayEntry[]> {
  const found = storageArea();
  if (!found) return [];
  try {
    const raw = await new Promise<Record<string, unknown>>((resolve, reject) => {
      found.area.get([SITE_DATA_REPLAY_STORAGE_KEY], (items: Record<string, unknown>) => {
        const err = (globalThis as { chrome?: any }).chrome?.runtime?.lastError;
        if (err) reject(new Error(String(err))); else resolve(items || {});
      });
    });
    return normalizeEntries((raw[SITE_DATA_REPLAY_STORAGE_KEY] as { items?: unknown })?.items);
  } catch {
    return []; // 读失败按空处理：本上下文内存视角仍然完整
  }
}

function normalizeEntries(value: unknown): ReplayEntry[] {
  if (!Array.isArray(value)) return [];
  const out: ReplayEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const siteId = (item as ReplayEntry).siteId;
    const kind = (item as ReplayEntry).kind;
    const externalId = (item as ReplayEntry).externalId;
    if (typeof siteId !== 'string' || typeof kind !== 'string' || typeof externalId !== 'string') continue;
    if (!siteId || !kind || !externalId) continue;
    const at = Number((item as ReplayEntry).at);
    const rawTarget = (item as ReplayEntry).target;
    const target: SiteDataReplayTarget | undefined = rawTarget === 'subscription' || rawTarget === 'discovery' || rawTarget === 'discovery-state' ? rawTarget : undefined;
    out.push({ siteId, kind, externalId, at: Number.isFinite(at) ? at : 0, ...(target ? { target } : {}) });
  }
  return out;
}

async function writeStorage(next: ReplayEntry[]): Promise<boolean> {
  const found = storageArea();
  if (!found) return true; // 无存储可用：内存即全部，视为已确认
  try {
    await new Promise<void>((resolve, reject) => {
      found.area.set({ [SITE_DATA_REPLAY_STORAGE_KEY]: { items: next } }, () => {
        const err = (globalThis as { chrome?: any }).chrome?.runtime?.lastError;
        if (err) reject(new Error(String(err))); else resolve();
      });
    });
    return true;
  } catch {
    return false;
  }
}

/** 合并两份名单（共享存储在前、本上下文在后），按引用去重保留较新时刻，再按 FIFO 截断到上限。 */
function mergeEntries(persisted: ReplayEntry[], local: ReplayEntry[]): ReplayEntry[] {
  const byKey = new Map<string, ReplayEntry>();
  for (const entry of [...persisted, ...local]) {
    const key = refKey(entry);
    const prev = byKey.get(key);
    if (!prev || entry.at >= prev.at) byKey.set(key, entry);
  }
  const merged = [...byKey.values()].sort((a, b) => a.at - b.at);
  return merged.length > SITE_DATA_REPLAY_MAX_REFS
    ? merged.slice(merged.length - SITE_DATA_REPLAY_MAX_REFS)
    : merged;
}

function schedulePersist(): void {
  queue = queue.then(async () => {
    const snapshot = rows;
    const persisted = await readStorage();
    const merged = mergeEntries(persisted, snapshot);
    const ok = await writeStorage(merged);
    if (ok) rows = merged;
  });
}

/** 登记一条待补做引用。同步返回，落盘排队；重复登记只更新时刻。 */
export function markSiteDataReplay(ref: SiteMovieRef): void {
  const entry: ReplayEntry = { siteId: ref.siteId, kind: ref.kind, externalId: ref.externalId, at: Date.now() };
  markSiteDataReplayEntry(entry);
}

/** 登记一条订阅/发现补做引用（site-data 写钩子冷窗口兜底）。 */
export function markSiteDataReplayTarget(target: SiteDataReplayTarget, ref: { siteId: string; kind: string; externalId: string }): void {
  markSiteDataReplayEntry({ siteId: ref.siteId, kind: ref.kind, externalId: ref.externalId, at: Date.now(), target });
}

function markSiteDataReplayEntry(entry: ReplayEntry): void {
  const key = refKey(entry);
  const index = rows.findIndex(row => refKey(row) === key);
  if (index >= 0) rows[index] = entry;
  else rows = [...rows, entry];
  if (rows.length > SITE_DATA_REPLAY_MAX_REFS) rows = rows.slice(rows.length - SITE_DATA_REPLAY_MAX_REFS);
  schedulePersist();
}

/** 取走全部待补做条目（含新域目标；清空共享存储与本上下文内存）；取走即清，补做失败由调用方决定放回。 */
export async function takeSiteDataReplayEntries(): Promise<ReplayEntry[]> {
  await queue;
  const persisted = await readStorage();
  const merged = mergeEntries(persisted, rows);
  rows = [];
  const found = storageArea();
  if (found) {
    try {
      await new Promise<void>((resolve) => { found.area.set({ [SITE_DATA_REPLAY_STORAGE_KEY]: { items: [] } }, () => resolve()); });
    } catch {
      // 清空失败：下一轮可能重复补做，而补做用的是当前真值，重复无害
    }
  }
  return merged;
}

/** 取走全部待补做引用（清空共享存储与本上下文内存）；取走即清，补做失败由调用方决定放回。 */
export async function takeSiteDataReplay(): Promise<SiteMovieRef[]> {
  const entries = await takeSiteDataReplayEntries();
  const movieEntries = entries.filter(entry => entry.target === undefined && entry.kind === 'movie');
  const otherEntries = entries.filter(entry => entry.target !== undefined || entry.kind !== 'movie');
  if (otherEntries.length > 0) await requeueSiteDataReplayEntries(otherEntries);
  return movieEntries.map(entry => ({ siteId: entry.siteId, kind: entry.kind as SiteMovieRef['kind'], externalId: entry.externalId }));
}

/** 放回（补做没成功时用），保持 FIFO 与上限。 */
export async function requeueSiteDataReplay(refs: SiteMovieRef[]): Promise<void> {
  const at = Date.now();
  rows = mergeEntries(rows, refs.map(ref => ({ siteId: ref.siteId, kind: ref.kind, externalId: ref.externalId, at })));
  schedulePersist();
}

/** 放回新域补做条目（补做没成功时用），保持 FIFO 与上限。 */
export async function requeueSiteDataReplayEntries(entries: ReplayEntry[]): Promise<void> {
  const at = Date.now();
  rows = mergeEntries(rows, entries.map(entry => ({ ...entry, at: entry.at || at })));
  schedulePersist();
}

/** 当前挂起条数（含其他上下文已落盘的），只读不清空。诊断与日志用，只许输出数字。 */
export async function peekSiteDataReplayCount(): Promise<number> {
  await queue;
  const persisted = await readStorage();
  return mergeEntries(persisted, rows).length;
}

/** 测试与 SW 复位用：清本上下文内存账（共享存储由下一次 take 清）。 */
export function resetSiteDataReplay(): void {
  rows = [];
  queue = Promise.resolve();
}
