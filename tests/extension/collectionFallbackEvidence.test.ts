/**
 * @file collectionFallbackEvidence.test.ts
 * @description 行为锁：系列/番号在容器缺失时读到的整页锚点回退结果，不算整替的证据，不许抹掉本机已有收藏
 * @module tests/extension
 *
 * 立约原因（12-08 取证）：10-06 那次只给片商/導演关了整页回退（`containerScoped` fail-closed），
 * 系列/番号留着一句 `doc.querySelectorAll('a[href*="/series/"]')` 的整页扫描。真机页面骨架里
 * 恒有带 ID 段的导航链接（`/series/uncensored`、`/video_codes/SSIS` 这类），所以只要
 * `#series` / `#codes` 容器改版不见了，这条支路就会读回**非 0 的垃圾**：
 * 12-08 用合成漂移页实测一次 —— 50 页全部读到同一批骨架链接，
 * `replaceCollectionListRecords` 的空结果保护只在"条数为 0"时生效，于是当场放行整替：
 * 删掉本机 2 条真收藏（`series:real1` / `series:real2`）、写进 2 条骨架垃圾，
 * 最后还给用户报一句「系列同步完成：共 2 个」+ `success:true`。
 *
 * 修法不是关掉回退（那会改掉 10-06 已定的解析语义），而是**给回退读来的结果打上出处**：
 * `parseCollectionItemsWithProvenance` 带 `viaFallback`，整替那一关多认这条——非 0 也不算证据。
 *
 * 本文件钉四件事：
 * 1. 解析器本身形状不变：`parseCollectionItemsFromHTML` 仍返回同样的数组（既有 6 处用例一字不改）；
 * 2. 出处标记正确：容器给出来的 = 不算回退；容器缺失但整页有锚点 = 算回退；整页也读不到 = 不算；
 * 3. 漂移页走完整条链：本机真收藏一条不少、骨架垃圾一条不写，返回值如实报没跑成；
 * 4. 正常页不受影响：容器在的时候整替照做（不许把这条链一并锁死）。
 */
import { describe, expect, it } from 'vitest';
import { ApiClient } from '../../apps/extension/src/dashboard/dataSync/api';

type ProvenanceClient = {
  parseCollectionItemsFromHTML(html: string, mode: CollectionMode): ParsedItem[];
  parseCollectionItemsWithProvenance(html: string, mode: CollectionMode): { items: ParsedItem[]; viaFallback: boolean };
  isEmptyCollectionConfirmedByPage(html: string, mode: CollectionMode): boolean;
  replaceCollectionListRecords(
    type: string,
    records: unknown[],
    emptyConfirmed: boolean,
    fallbackUsed?: boolean,
  ): Promise<{ applied: boolean; guardText: string }>;
  fetchWithRetry(url: string, init?: RequestInit): Promise<Response>;
  delay(ms: number): Promise<void>;
  sendDbMessage<T>(type: string, payload?: unknown): Promise<T>;
  syncUserSeries(userProfile: unknown, onProgress?: (p: unknown) => void, abortSignal?: AbortSignal): Promise<SyncLike>;
  syncUserLabels(userProfile: unknown, onProgress?: (p: unknown) => void, abortSignal?: AbortSignal): Promise<SyncLike>;
};
type CollectionMode = 'series' | 'labels' | 'makers' | 'directors';
type ParsedItem = { id: string; name: string; moviesCount?: number };
type SyncLike = { success: boolean; syncedCount: number; message: string };

/** JavDB 顶部导航常驻的骨架链接：带 ID 段，正是整页扫描会抓进去的那批（10-06 recon 记录同类形状）。 */
const NAV_SKELETON = `
  <nav class="navbar">
    <a href="/series" title="系列">系列</a>
    <a href="/series/uncensored" title="無碼">無碼</a>
    <a href="/series/hd" title="高清">高清</a>
    <a href="/video_codes/SSIS">SSIS</a>
    <a href="/video_codes/FC2">FC2</a>
  </nav>`;

/** 漂移页：这一型的容器整个不见了（改版换名），页面别处只剩导航锚点。 */
const driftSeriesPage = `<html><head><title>JavDB</title></head><body>${NAV_SKELETON}
  <main><div class="columns"><div class="column is-10"><div class="renamed-container">
    <div class="card">真收藏卡片，改版后既不叫 .box 也没有 id="series-..."</div>
  </div></div></div></main></body></html>`;

const driftLabelsPage = `<html><head><title>JavDB</title></head><body>${NAV_SKELETON}
  <main><div class="renamed-container"><div class="card">真番号前缀卡</div></div></main></body></html>`;

/** 正常页：容器在、条目在，与 10-06 锁定的真机形状一致。 */
const goodSeriesPage = `<html><head><title>JavDB</title></head><body>${NAV_SKELETON}
  <div class="columns user-container"><div class="section-container" id="series">
    <div class="box" id="series-eb7x"><strong>真系列甲</strong><a href="/series/eb7x"><span>5</span></a></div>
    <div class="box" id="series-k9p2"><strong>真系列乙</strong><a href="/series/k9p2"><span>2</span></a></div>
  </div></div></body></html>`;

/** 本机已有两条真收藏；整替一旦放行，这两条就会被删掉。 */
const EXISTING_SERIES = [
  { id: 'series:real1', type: 'series', name: '本机真收藏一', source: 'javdb' },
  { id: 'series:real2', type: 'series', name: '本机真收藏二', source: 'javdb' },
];

/** 造一个只读页面的 ApiClient 替身：fetch 恒返回同一份 HTML，DB 调用全部记下来。 */
function stubbed(html: string) {
  const client = new ApiClient() as unknown as ProvenanceClient;
  const fetched: string[] = [];
  client.fetchWithRetry = async (url: string) => {
    fetched.push(url);
    return { ok: true, status: 200, text: async () => html } as Response;
  };
  client.delay = async () => {};
  const db: Array<{ type: string; payload: unknown }> = [];
  client.sendDbMessage = async <T,>(type: string, payload?: unknown): Promise<T> => {
    db.push({ type, payload });
    if (type === 'DB:LISTS_GET_ALL') return { success: true, records: EXISTING_SERIES } as never;
    return { success: true } as never;
  };
  return { client, fetched, db };
}

describe('收藏整页锚点回退不算整替证据（12-08 取证）', () => {
  it('解析器形状不变：parseCollectionItemsFromHTML 仍返回同样的数组', () => {
    const client = new ApiClient() as unknown as ProvenanceClient;
    // 漂移页：仍会读回骨架垃圾（回退本身没关，10-06 语义不动）
    expect(client.parseCollectionItemsFromHTML(driftSeriesPage, 'series').map(i => i.id))
      .toEqual(['uncensored', 'hd']);
    // 正常页：容器里的真条目
    expect(client.parseCollectionItemsFromHTML(goodSeriesPage, 'series').map(i => i.id))
      .toEqual(['eb7x', 'k9p2']);
  });

  it('出处标记：容器给出的不算回退；容器缺失但整页有锚点的算回退；整页也读不到的不算', () => {
    const client = new ApiClient() as unknown as ProvenanceClient;

    const drift = client.parseCollectionItemsWithProvenance(driftSeriesPage, 'series');
    expect(drift.viaFallback, '容器缺失 + 整页锚点必须标成回退').toBe(true);

    const good = client.parseCollectionItemsWithProvenance(goodSeriesPage, 'series');
    expect(good.viaFallback, '容器给出的条目不许标成回退').toBe(false);

    const nothing = client.parseCollectionItemsWithProvenance(
      `<html><body><main>一个锚点都没有</main></body></html>`, 'series');
    expect(nothing.items).toEqual([]);
    expect(nothing.viaFallback, '整页也读不到东西时没有垃圾可担心，不必标回退').toBe(false);

    // 空态页（容器在、正面写着「暫無內容」）走容器那一支，不算回退
    const emptyBox = `<html><body>${NAV_SKELETON}
      <div class="section-container" id="series"><div class="box"><a href="/login">暫無內容</a></div></div></body></html>`;
    expect(client.parseCollectionItemsWithProvenance(emptyBox, 'series').viaFallback).toBe(false);
    expect(client.isEmptyCollectionConfirmedByPage(emptyBox, 'series')).toBe(true);
  });

  it('replaceCollectionListRecords：条数非 0 但 fallbackUsed=true → 不整替，一条都不动', async () => {
    const client = new ApiClient() as unknown as ProvenanceClient;
    const junk = [{ id: 'series:uncensored', type: 'series', name: '無碼', source: 'javdb' }];
    const outcome = await client.replaceCollectionListRecords('series', junk, false, true);
    expect(outcome.applied, '回退读来的结果拿到了整替许可').toBe(false);
    expect(outcome.guardText, '没跑成时要说清是回退读来的，不能复用"一个都没读到"那句').toContain('容器');
    expect(outcome.guardText).not.toContain('一个系列收藏都没读到');
  });

  it('整条链：漂移页跑一趟，本机真收藏一条不少、骨架垃圾一条不写、如实报没跑成', async () => {
    const { client, fetched, db } = stubbed(driftSeriesPage);
    const result = await client.syncUserSeries({ username: 'probe', isLoggedIn: true });

    expect((result as SyncLike).success, '没跑成却被记成跑完了').toBe(false);
    expect((result as SyncLike).message).toContain('没有动');
    expect((result as SyncLike).syncedCount).toBe(0);

    const deletes = db.filter(d => d.type === 'DB:LISTS_DELETE').map(d => (d.payload as { id: string }).id);
    const puts = db.filter(d => d.type === 'DB:LISTS_BULK_PUT')
      .flatMap(d => ((d.payload as { records?: unknown[] }).records || []));
    expect(deletes, '骨架垃圾这一趟把本机真收藏删掉了').toEqual([]);
    expect(puts, '骨架垃圾被写进了本机').toEqual([]);
    expect(fetched.length, '容器缺失却不拿它当证据时，仍会把 50 页翻满——这条留作已知成本').toBeGreaterThan(1);
  });

  it('番号同一条支路：容器 #codes 缺失 → 不落库、报没跑成', async () => {
    const { client, db } = stubbed(driftLabelsPage);
    const result = await client.syncUserLabels({ username: 'probe', isLoggedIn: true });
    expect((result as SyncLike).success).toBe(false);
    expect(db.filter(d => d.type === 'DB:LISTS_BULK_PUT')).toHaveLength(0);
    expect(db.filter(d => d.type === 'DB:LISTS_DELETE')).toHaveLength(0);
  });

  it('正常页不受影响：容器在的时候整替照做（别把这条链一起锁死）', async () => {
    const { client, db } = stubbed(goodSeriesPage);
    const result = await client.syncUserSeries({ username: 'probe', isLoggedIn: true });
    expect((result as SyncLike).success, '容器给出真条目却被拦下了').toBe(true);
    expect((result as SyncLike).syncedCount).toBe(2);
    const puts = db.filter(d => d.type === 'DB:LISTS_BULK_PUT')
      .flatMap(d => ((d.payload as { records?: Array<{ id: string }> }).records || []));
    expect(puts.map(r => r.id).sort()).toEqual(['series:eb7x', 'series:k9p2']);
  });
});
