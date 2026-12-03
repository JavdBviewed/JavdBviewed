/**
 * @file siteActorRefreshWorkflow.test.ts
 * @description 站点演员的「同步」：哪条记录走这一站的重读流程、写进去几条怎么说
 * @module dashboard/tabs/actors
 */
import { describe, expect, it, vi } from 'vitest';
import type { ActorRecord } from '../../../types';
import {
  SITE_ACTOR_REFRESH_SOURCES,
  claimSiteRound,
  refreshSiteActorWorkflow,
  resolveActorSiteRefresh,
} from './siteActorRefreshWorkflow';
import { buildActorMetadataRefreshToast } from './metadataRefreshModel';

function siteActor(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'stripchat-123',
    name: 'newbie',
    source: 'stripchat',
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

function javdbActor(): ActorRecord {
  return {
    id: 'javdb-1',
    name: '有码女优',
    source: 'javdb',
    aliases: [],
    gender: 'female',
    category: 'censored',
    createdAt: 1,
    updatedAt: 1,
    details: { worksCount: 10 },
  };
}

function deps(over: Partial<Parameters<typeof refreshSiteActorWorkflow>[1]> = {}) {
  return {
    runRound: vi.fn().mockResolvedValue({ ok: true, applied: true, written: 2 }),
    reloadActors: vi.fn().mockResolvedValue(undefined),
    refreshStats: vi.fn().mockResolvedValue(undefined),
    dispatchDataUpdated: vi.fn(),
    log: vi.fn(),
    ...over,
  };
}

describe('站点演员同步路径', () => {
  it('有影片的记录走 JavDB 元数据刷新，不走这一站的重读', () => {
    expect(resolveActorSiteRefresh(javdbActor())).toBeNull();
  });

  it('StripChat 的记录走关注页那一轮重读', () => {
    expect(resolveActorSiteRefresh(siteActor())).toEqual({ siteId: 'stripchat', siteLabel: 'StripChat' });
    expect(SITE_ACTOR_REFRESH_SOURCES.map(source => source.siteId)).toEqual(['stripchat']);
  });

  it('没接上读取流程的站点不给"能点"的同步', () => {
    // 未登记的来源归 AV-LIVE，但这一站还没有能重读的入口
    expect(resolveActorSiteRefresh(siteActor({ source: 'chaturbate' }))).toBeNull();
    expect(resolveActorSiteRefresh(null)).toBeNull();
  });
});

describe('一批里同一站只重读一次', () => {
  it('同一站第二次不再跑，别的站照跑', () => {
    const claimed = new Set<string>();
    expect(claimSiteRound(claimed, 'stripchat')).toBe(true);
    expect(claimSiteRound(claimed, 'stripchat')).toBe(false);
    expect(claimSiteRound(claimed, 'otherlive')).toBe(true);
  });
});

describe('站点演员同步这一轮怎么说', () => {
  it('写进去几条：报这一站更新了几条，并让列表重读一次', async () => {
    const d = deps();
    const result = await refreshSiteActorWorkflow(siteActor(), d);

    expect(d.runRound).toHaveBeenCalledTimes(1);
    expect(d.reloadActors).toHaveBeenCalledTimes(1);
    expect(d.refreshStats).toHaveBeenCalledTimes(1);
    expect(d.dispatchDataUpdated).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect(result.siteRefresh).toEqual({ siteLabel: 'StripChat', written: 2 });

    const toast = buildActorMetadataRefreshToast(result);
    expect(toast.type).toBe('success');
    expect(toast.message).toBe('StripChat 的资料已刷新，这一站更新了 2 条记录');
    // 这类记录没有 wiki、没有作品，提示语不提它们
    expect(toast.message).not.toContain('Wiki');
    expect(toast.message).not.toContain('作品');
  });

  it('和本机一致：不重画列表，说这次没有要改的内容', async () => {
    const d = deps({ runRound: vi.fn().mockResolvedValue({ ok: true, applied: false, written: 0 }) });
    const result = await refreshSiteActorWorkflow(siteActor(), d);

    expect(d.reloadActors).not.toHaveBeenCalled();
    expect(d.dispatchDataUpdated).not.toHaveBeenCalled();
    const toast = buildActorMetadataRefreshToast(result);
    expect(toast.type).toBe('info');
    expect(toast.message).toBe('StripChat 的资料和本机一致，这次没有要改的内容');
  });

  it('这一轮没跑成：把原因原样说出来，不当成成功', async () => {
    const d = deps({ runRound: vi.fn().mockResolvedValue({ ok: false, message: '这一站这次没读到关注页，稍后再试一次' }) });
    const result = await refreshSiteActorWorkflow(siteActor(), d);

    expect(result.success).toBe(false);
    expect(d.reloadActors).not.toHaveBeenCalled();
    const toast = buildActorMetadataRefreshToast(result);
    expect(toast.type).toBe('warning');
    expect(toast.message).toBe('StripChat 的资料没刷新成：这一站这次没读到关注页，稍后再试一次');
  });
});
