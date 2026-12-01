/**
 * @file actorSiteIsolation.dom.test.ts
 * @description 隔离用例（界面侧）：主播不请求增强信息、不打开 JavDB 演员页
 * @module tests/dom
 */
import { describe, expect, it, vi } from 'vitest';
import type { ActorRecord } from '../../apps/extension/src/types';
import { refreshActorMetadataWorkflow } from '../../apps/extension/src/dashboard/tabs/actors/metadataRefreshWorkflow';
import { openActorWorksWorkflow } from '../../apps/extension/src/dashboard/tabs/actors/actorSingleActionWorkflow';

function streamer(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'live-1',
    name: 'newbie',
    source: 'stripchat',
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://zh.stripchat.com/newbie',
    createdAt: 1,
    updatedAt: 1,
    identities: [{ siteId: 'stripchat', current: 'newbie', former: ['oldbie'], currentUrl: 'https://zh.stripchat.com/newbie', confirmedAt: 7 }],
    ...over,
  };
}

describe('主播不参与 JavDB 资料刷新', () => {
  it('刷新一次都不发起请求，也不写库', async () => {
    const fetchActorPage = vi.fn();
    const saveActor = vi.fn();
    const deps = {
      getActorById: vi.fn(async () => streamer()),
      buildActorUrl: vi.fn(async () => 'https://javdb.com/actors/live-1'),
      fetchActorPage,
      getActorRemarks: vi.fn(async () => null),
      saveActor,
      reloadActors: vi.fn(),
      refreshStats: vi.fn(),
      dispatchDataUpdated: vi.fn(),
      log: vi.fn(),
    };

    await expect(refreshActorMetadataWorkflow('live-1', deps)).rejects.toThrow(/不支持从 JavDB 刷新资料/);

    expect(fetchActorPage).not.toHaveBeenCalled();
    expect(buildUrlWasCalled(deps)).toBe(false);
    expect(saveActor).not.toHaveBeenCalled();
  });

  it('JavDB 演员不受影响（原链路照发请求）', async () => {
    const javdbActor: ActorRecord = {
      id: 'actor-1', name: 'Old', aliases: [], gender: 'female', category: 'censored',
      profileUrl: 'https://javdb.com/actors/actor-1', createdAt: 1, updatedAt: 1,
    };
    const fetchActorPage = vi.fn(async () => ({ ok: false, status: 500, statusText: '服务器错误', text: async () => '' }));
    const deps = {
      getActorById: vi.fn(async () => javdbActor),
      buildActorUrl: vi.fn(async () => 'https://javdb.com/actors/actor-1'),
      fetchActorPage,
      getActorRemarks: vi.fn(async () => null),
      saveActor: vi.fn(),
      reloadActors: vi.fn(),
      refreshStats: vi.fn(),
      dispatchDataUpdated: vi.fn(),
      log: vi.fn(),
    };

    await expect(refreshActorMetadataWorkflow('actor-1', deps)).rejects.toThrow(/500/);
    expect(fetchActorPage).toHaveBeenCalledTimes(1);
  });
});

describe('没有影片的站点记录不进作品入口', () => {
  it('点头像开的是平台主页，不是 JavDB 演员页', async () => {
    const openUrl = vi.fn();
    const buildActorUrl = vi.fn(async () => 'https://javdb.com/actors/live-1');
    const deps = {
      getActorById: vi.fn(async () => streamer()),
      buildActorUrl,
      openUrl,
      showMessage: vi.fn(),
      log: vi.fn(),
      logError: vi.fn(),
    };

    await openActorWorksWorkflow('live-1', deps);

    expect(openUrl).toHaveBeenCalledWith('https://zh.stripchat.com/newbie');
    expect(buildActorUrl).not.toHaveBeenCalled();
  });

  it('没有主页地址时给一句说明，不去拼 JavDB 链接', async () => {
    const openUrl = vi.fn();
    const showMessage = vi.fn();
    const deps = {
      getActorById: vi.fn(async () => streamer({ profileUrl: '' })),
      buildActorUrl: vi.fn(async () => 'https://javdb.com/actors/live-1'),
      openUrl,
      showMessage,
      log: vi.fn(),
      logError: vi.fn(),
    };

    await openActorWorksWorkflow('live-1', deps);

    expect(openUrl).not.toHaveBeenCalled();
    expect(showMessage).toHaveBeenCalledWith('还没有记录这个人的主页地址', 'info');
  });

  it('JavDB 演员仍开作品页', async () => {
    const openUrl = vi.fn();
    const deps = {
      getActorById: vi.fn(async () => ({
        id: 'actor-1', name: 'Old', aliases: [], gender: 'female', category: 'censored',
        profileUrl: 'https://javdb.com/actors/actor-1', createdAt: 1, updatedAt: 1,
      } as ActorRecord)),
      buildActorUrl: vi.fn(async () => 'https://javdb.com/actors/actor-1'),
      openUrl,
      showMessage: vi.fn(),
      log: vi.fn(),
      logError: vi.fn(),
    };

    await openActorWorksWorkflow('actor-1', deps);

    expect(openUrl).toHaveBeenCalledWith('https://javdb.com/actors/actor-1');
  });
});

function buildUrlWasCalled(deps: { buildActorUrl: () => unknown }): boolean {
  return vi.mocked(deps.buildActorUrl as never).mock.calls.length > 0;
}
