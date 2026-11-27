/**
 * @file newWorkLocalDeletes.ts
 * 新作品「本机删除」的本地墓碑（决策 C：本机删除默认只影响本机，但重拉不能让它复活）。
 *
 * 背景：`newWorksDelete()` 只做 `db.delete`，既不上报云端也不留痕迹（见
 * `syncStarvationWatch.ts` 头注释与工单
 * `.trellis/tasks/11-22-test-hall/research/2026-11-24-newwork-deletion-decision.md`）。
 * 于是「游标归零重拉」会把用户删过的行整批拉回来，重拉因此变成双刃剑。
 * 这里补的就是那一层痕迹：删除记一笔 id，同步落库前按它过滤。
 *
 * 语义边界（刻意保守）：
 * - 只影响 `new_work`。视频/清单/演员是软删 + 墓碑上报，语义不同，别套用。
 * - 墓碑是**本机**状态，不上云，不跨设备。
 * - 本地重新写入同一 id（扫描或用户操作，即 `skipCloudEnqueue !== true` 那条路）＝撤销墓碑；
 *   收到**远端墓碑**也撤销（云端已没有这行，留着只会白白压制）。
 * - 只保留最近 `MAX_ENTRIES` 条（超出丢最旧），宁可漏压制也不要无界增长。
 */

const KEY = 'newwork_local_deletes_v1';
const MAX_ENTRIES = 5000;
const MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000; // 180 天前的删除不再压制（早于任何现实的重拉场景）

type Entry = { id: string; at: number };

function normalizeId(id: unknown): string {
  return String(id ?? '').trim();
}

async function readAll(): Promise<Entry[]> {
  try {
    const stored = await chrome.storage.local.get(KEY);
    const raw = stored?.[KEY];
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item: any) => ({ id: normalizeId(item?.id), at: Number(item?.at) }))
      .filter((item: Entry) => item.id && Number.isFinite(item.at));
  } catch {
    return [];
  }
}

async function writeAll(entries: Entry[]): Promise<void> {
  const trimmed = entries.slice(-MAX_ENTRIES);
  try {
    await chrome.storage.local.set({ [KEY]: trimmed });
  } catch { /* 存储不可用（单测/异常环境）：压制失败退化为旧行为，不抛 */ }
}

/** 记一笔本机删除（重复记同一 id 会把时间推到最新，符合「刚删过」语义）。 */
export async function markNewWorkLocallyDeleted(id: unknown): Promise<void> {
  const key = normalizeId(id);
  if (!key) return;
  const entries = await readAll();
  const at = Date.now();
  const rest = entries.filter((e) => e.id !== key);
  rest.push({ id: key, at });
  await writeAll(rest);
}

/** 撤销本机删除墓碑。 */
export async function clearNewWorkLocalDelete(id: unknown): Promise<void> {
  const key = normalizeId(id);
  if (!key) return;
  const entries = await readAll();
  const rest = entries.filter((e) => e.id !== key);
  if (rest.length === entries.length) return;
  await writeAll(rest);
}

export async function clearNewWorkLocalDeletes(ids: Iterable<unknown>): Promise<void> {
  const keys = new Set(Array.from(ids, normalizeId).filter(Boolean));
  if (!keys.size) return;
  const entries = await readAll();
  const rest = entries.filter((e) => !keys.has(e.id));
  if (rest.length === entries.length) return;
  await writeAll(rest);
}

/** 给定 id 列表，返回其中「本机删过、重拉时应压制」的那部分。 */
export async function filterSuppressedNewWorkIds(ids: Iterable<unknown>): Promise<Set<string>> {
  const wanted = new Set(Array.from(ids, normalizeId).filter(Boolean));
  if (!wanted.size) return new Set();
  const now = Date.now();
  const entries = await readAll();
  const suppressed = new Set<string>();
  for (const e of entries) {
    if (!wanted.has(e.id)) continue;
    if (now - e.at > MAX_AGE_MS) continue;
    suppressed.add(e.id);
  }
  return suppressed;
}

/** 诊断用：当前墓碑条数与最旧时间。 */
export async function readNewWorkLocalDeleteStats(): Promise<{ count: number; oldestAt: number | null }> {
  const entries = await readAll();
  return {
    count: entries.length,
    oldestAt: entries.length ? entries[0].at : null,
  };
}
