/**
 * @file automaticMovieServiceAutoRecord.test.ts
 * @description 详情页自动录入的整组写入只填空成员，不改写已写成员；手点仍整组一起改
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutomaticMovieService } from '../../apps/extension/src/features/workMetadata/automaticMovieService';
import { canonicalSourceStateSnapshot, initialLocalMovie } from '../../apps/extension/src/features/workMetadata/automaticMovieState';
import { parseSiteMovieRequest, siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { AutomaticMovieSnapshot } from '../../apps/extension/src/shared/protocols/automaticMovieState';

const refs: SiteMovieRef[] = [
  { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' },
  { siteId: 'javbus', kind: 'movie', externalId: 'abc-001' },
];

let rows: Map<string, SiteMovieRecord | null>;
let writeSnapshot: ReturnType<typeof vi.fn>;
let service: ReturnType<typeof createAutomaticMovieService>;

function seededRow(index: number, extra: Partial<SiteMovieRecord>): SiteMovieRecord {
  return { ...initialLocalMovie(refs[index]), ...extra };
}

function buildSnapshot(): AutomaticMovieSnapshot {
  return { members: refs.map(ref => ({ ref, state: rows.get(siteMovieKey(ref)) ?? null })), heads: [] };
}

/** 复刻 automaticMovieStateStore.ts:50 的硬约束：next 必须与 current.members 等长等键，否则整笔写回滚。 */
function writeLikeStore(ref: SiteMovieRef, mutate: (current: AutomaticMovieSnapshot | null) => SiteMovieRecord[]): AutomaticMovieSnapshot {
  const current = buildSnapshot();
  const next = mutate(current);
  if (next.length !== current.members.length || next.some((row, i) => row.key !== siteMovieKey(current.members[i].ref))) {
    throw new Error('作品来源或状态已变化，请刷新后重新选择');
  }
  for (const row of next) rows.set(row.key, row);
  return { ...current, members: current.members.map((member, i) => ({ ref: member.ref, state: next[i] })) };
}

async function command(extra: Record<string, unknown> = {}) {
  const request = parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ref: refs[1], status: 'browsed', expectedBindingRevision: 0, ...extra });
  if (request.type !== 'SITE_MOVIE:SET_STATUS') throw new Error('unexpected request');
  return service.change(request, initialLocalMovie(refs[1]));
}

beforeEach(() => {
  // 第一条成员是用户手点过的「已看」（updatedAt>0），第二条成员从未写过（无行）。
  rows = new Map([
    [siteMovieKey(refs[0]), seededRow(0, { status: 'viewed', statusChoice: 'viewed', updatedAt: 1000, stateRevision: 1 })],
    [siteMovieKey(refs[1]), null],
  ]);
  writeSnapshot = vi.fn(async (ref: SiteMovieRef, mutate: (current: AutomaticMovieSnapshot | null) => SiteMovieRecord[]) => writeLikeStore(ref, mutate));
  service = createAutomaticMovieService({
    readSnapshots: async inputs => new Map(inputs.map(ref => [siteMovieKey(ref), buildSnapshot()])),
    writeSnapshot,
    findLegacy: async () => new Map(),
    patchLegacy: vi.fn(),
    getLists: async () => [],
    readMedia: async () => new Map(),
  });
});

describe('automatic record on an existing work group', () => {
  it('fills only the unwritten member and leaves the manually marked member byte-identical', async () => {
    const untouched = structuredClone(rows.get(siteMovieKey(refs[0])));
    const saved = await command({ automatic: true });
    const first = rows.get(siteMovieKey(refs[0]));
    const second = rows.get(siteMovieKey(refs[1]));
    // 已写成员整行原样（同一 updatedAt、同一 stateRevision），未被这次自动录入改写。
    expect(first).toEqual(untouched);
    expect(second).toMatchObject({ status: 'browsed', statusChoice: 'browsed', stateRevision: 1 });
    // 回读的是组聚合视图：两个成员现在各有各的选择，按契约投出 null 并报分歧，而不是替用户挑一个。
    expect(saved).toMatchObject({ ref: refs[1], status: null, group: { count: 2, conflicts: { status: true } } });
    // 两条成员都在同一笔写里提交（等长等键），跳过靠回填原行实现。
    expect(writeSnapshot).toHaveBeenCalledTimes(1);
  });

  it('keeps every already-written member of a fully recorded group untouched', async () => {
    rows.set(siteMovieKey(refs[0]), seededRow(0, { status: 'viewed', statusChoice: 'viewed', updatedAt: 1000, stateRevision: 1 }));
    rows.set(siteMovieKey(refs[1]), seededRow(1, { status: 'want', statusChoice: 'want', updatedAt: 2000, stateRevision: 1 }));
    const before = canonicalSourceStateSnapshot([...rows.values()]);
    await command({ automatic: true });
    expect(canonicalSourceStateSnapshot([...rows.values()])).toBe(before);
  });

  it('still rewrites the whole group when the write carries no automatic marker', async () => {
    const saved = await command();
    expect(saved).toMatchObject({ ref: refs[1], status: 'browsed' });
    expect(rows.get(siteMovieKey(refs[0]))).toMatchObject({ status: 'browsed', statusChoice: 'browsed', stateRevision: 2 });
    expect(rows.get(siteMovieKey(refs[0]))?.updatedAt).toBeGreaterThan(0);
  });

  it('treats an explicit automatic:false as the user action it claims to be', async () => {
    await command({ automatic: false });
    expect(rows.get(siteMovieKey(refs[0]))).toMatchObject({ status: 'browsed', stateRevision: 2 });
  });

  // 面板侧载荷必须原样过协议白名单：加字段与登记白名单漏一处，线上表现就是自动录入静默失败（同 06d15a880 一族）。
  it('carries the marker through the real message parser in the exact panel payload shape', () => {
    const panelPayload = { type: 'SITE_MOVIE:SET_STATUS', ref: refs[1], status: 'browsed', automatic: true, expectedBindingRevision: 0, title: 'Synthetic abc-001', categories: ['abc'] };
    expect(parseSiteMovieRequest(structuredClone(panelPayload))).toEqual(panelPayload);
    expect(() => parseSiteMovieRequest({ ...panelPayload, automatic: 'yes' })).toThrow('自动录入标记无效');
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_FAVORITE', ref: refs[1], isFavorite: true, expectedBindingRevision: 0, automatic: true })).toThrow('影片参数无效');
  });

  // 只锁既有行为、不主张对错，给 :46 那条聚合留一份实测读数：组可见时回给面板的 updatedAt 是整组最大值，不是本页成员自己那行的值。
  // 面板 :150 的自动录入门槛读的就是这个字段，所以「同组任一成员写过」就会让本页这次自动录入整体不再触发；这一笔没改它。
  it('reports the aggregated group updatedAt rather than the requesting member row while the group is visible', async () => {
    rows.set(siteMovieKey(refs[0]), seededRow(0, { status: 'viewed', statusChoice: 'viewed', updatedAt: 9000, stateRevision: 1 }));
    rows.set(siteMovieKey(refs[1]), seededRow(1, { status: 'browsed', statusChoice: 'browsed', updatedAt: 1000, stateRevision: 1 }));
    const input = refs.map(r => ({ ...initialLocalMovie(r), updatedAt: rows.get(siteMovieKey(r))?.updatedAt ?? 0, authority: { kind: 'local' as const } }));
    const projected = await service.projectViews(input);
    expect(projected[1]).toMatchObject({ ref: refs[1], updatedAt: 9000 });
    expect(projected[1].updatedAt).not.toBe(rows.get(siteMovieKey(refs[1]))?.updatedAt);
  });
});
