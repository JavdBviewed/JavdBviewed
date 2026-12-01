/**
 * @file streamerFollowMerge.test.ts
 * @description 关注页采集结果 → 演员记录合并计划：自动改名跟随与缺编号兜底
 *
 * 所有人名/编号均为合成假值（zqfake- 前缀、700000xx），只验形态不指真人。
 */
import { describe, expect, it, vi } from 'vitest';
import type { ActorRecord } from '../../types';
import {
  DEFAULT_STABLE_ID_MISSING_RATIO_LIMIT,
  applyStreamerFollowPlan,
  planStreamerFollowMerge,
  type ObservedFollow,
} from './streamerFollowMerge';

const NOW = 1733000000000;
const SITE = 'stripchat';

function streamerActor(overrides: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'stripchat-70000001',
    name: 'zqfake-alpha',
    source: SITE,
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://www.stripchat.com/zqfake-alpha',
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 86_400_000,
    identities: [{
      siteId: SITE,
      current: 'zqfake-alpha',
      former: [],
      currentUrl: 'https://www.stripchat.com/zqfake-alpha',
      confirmedAt: NOW - 86_400_000,
      platformStableId: '70000001',
    }],
    ...overrides,
  };
}

function mint(entry: ObservedFollow): string {
  return `${SITE}-${entry.platformStableId ?? `x-${entry.userName}`}`;
}

function plan(observed: ObservedFollow[], actors: ActorRecord[], extra: Record<string, unknown> = {}) {
  return planStreamerFollowMerge({ actors, siteId: SITE, observed, now: NOW, mintActorId: mint, ...extra });
}

describe('改名跟随主路径：平台编号即凭据', () => {
  it('同一 platformStableId 换了用户名：旧名并入 former、current 换新名，不需要人工确认', () => {
    const actor = streamerActor();
    const result = plan([{ userName: 'zqfake-renamed', platformStableId: '70000001' }], [actor]);
    expect(result.trusted).toBe(true);
    expect(result.stats.renamed).toBe(1);
    expect(result.stats.ambiguous).toBe(0);
    expect(result.updates).toHaveLength(1);
    const update = result.updates[0];
    expect(update.rename).toEqual({ from: 'zqfake-alpha', to: 'zqfake-renamed' });
    const identity = update.after.identities?.[0];
    expect(identity?.current).toBe('zqfake-renamed');
    expect(identity?.former).toEqual(['zqfake-alpha']);
    expect(identity?.platformStableId).toBe('70000001');
    expect(identity?.confirmedAt).toBe(NOW);
    // 内部编号与别名一动不动；展示名跟着当前用户名走
    expect(update.after.id).toBe(actor.id);
    expect(update.after.aliases).toEqual(actor.aliases);
    expect(update.after.name).toBe('zqfake-renamed');
  });

  it('改名绕回老名字（P→Q→P）：当前名不会同时留在历史里', () => {
    const actor = streamerActor({
      name: 'zqfake-beta',
      identities: [{
        siteId: SITE,
        current: 'zqfake-beta',
        former: ['zqfake-alpha'],
        currentUrl: 'https://www.stripchat.com/zqfake-beta',
        confirmedAt: NOW - 1000,
        platformStableId: '70000001',
      }],
    });
    const result = plan([{ userName: 'zqfake-alpha', platformStableId: '70000001' }], [actor]);
    const identity = result.updates[0].after.identities?.[0];
    expect(identity?.current).toBe('zqfake-alpha');
    // 绕回来时：'zqfake-alpha' 从历史挪回当前，被替换下来的 'zqfake-beta' 进历史——
    // 当前名绝不与历史名重复，历史也没有凭空丢失
    expect(identity?.former).toEqual(['zqfake-beta']);
  });

  it('多个历史名按确认顺序并集保留，新旧名追加在末尾', () => {
    const actor = streamerActor({
      name: 'zqfake-gamma',
      identities: [{
        siteId: SITE,
        current: 'zqfake-gamma',
        former: ['zqfake-alpha', 'zqfake-beta'],
        currentUrl: '',
        confirmedAt: NOW - 1000,
        platformStableId: '70000001',
      }],
    });
    const result = plan([{ userName: 'zqfake-delta', platformStableId: '70000001' }], [actor]);
    expect(result.updates[0].after.identities?.[0].former).toEqual(['zqfake-alpha', 'zqfake-beta', 'zqfake-gamma']);
  });

  it('手动锁过展示名的人：身份列表照改，展示名不抢', () => {
    const actor = streamerActor({ manuallyEditedFields: ['name'] });
    const result = plan([{ userName: 'zqfake-renamed', platformStableId: '70000001' }], [actor]);
    expect(result.updates[0].after.identities?.[0].current).toBe('zqfake-renamed');
    expect(result.updates[0].after.name).toBe(actor.name);
  });

  it('头像随采集更新，主页地址跟着新名走', () => {
    const actor = streamerActor();
    const result = plan([{
      userName: 'zqfake-renamed',
      platformStableId: '70000001',
      profileUrl: 'https://www.stripchat.com/zqfake-renamed',
      avatarUrl: 'https://img.fake-cdn.example/1/2/3.jpg',
    }], [actor]);
    const after = result.updates[0].after;
    expect(after.avatarUrl).toBe('https://img.fake-cdn.example/1/2/3.jpg');
    expect(after.profileUrl).toBe('https://www.stripchat.com/zqfake-renamed');
    expect(after.identities?.[0].currentUrl).toBe('https://www.stripchat.com/zqfake-renamed');
  });
});

describe('缺平台编号的兜底路径', () => {
  it('缺编号的条目只按名字回填头像/主页，绝不自动改名', () => {
    const actor = streamerActor();
    // 这批只有一条且缺编号（100% 缺失会触发防污染闸），本用例验的是回填行为：上限放宽注入
    const result = plan([{
      userName: 'zqfake-alpha',
      avatarUrl: 'https://img.fake-cdn.example/9/9/9.jpg',
      profileUrl: 'https://www.stripchat.com/zqfake-alpha',
    }], [actor], { stableIdMissingRatioLimit: 1 });
    expect(result.stats.renamed).toBe(0);
    expect(result.stats.refreshed).toBe(1);
    expect(result.updates[0].after.avatarUrl).toBe('https://img.fake-cdn.example/9/9/9.jpg');
    expect(result.updates[0].after.identities?.[0].current).toBe('zqfake-alpha');
  });

  it('缺编号且页面显示的名字与库里不同：不动任何东西（没凭据就不改）', () => {
    const actor = streamerActor();
    // 单条缺编号在这批里占比 100%——本用例验的是"绝不自动改名"，把防污染闸放宽注入
    const result = plan([{ userName: 'zqfake-someone-else' }], [actor], { stableIdMissingRatioLimit: 1 });
    // 查无此人会新建（这是新用户关注的另一个主播），但绝不是把旧记录改名
    expect(result.stats.renamed).toBe(0);
    expect(result.creates).toHaveLength(1);
    expect(result.creates[0].identities?.[0].platformStableId).toBeUndefined();
    expect(result.updates).toHaveLength(0);
    expect(actor.identities?.[0].current).toBe('zqfake-alpha');
  });

  it('旧名反查那套启发式仍是缺编号身份的通道：唯一候选自动跟、多候选交人确认（行为不变）', async () => {
    const { decideRenameFollow } = await import('./identityRenameFollow');
    const actor = streamerActor();
    const unique = decideRenameFollow({
      actor,
      siteId: SITE,
      now: NOW,
      lookup: { status: 'candidates', platformMarksAsFormer: true, candidates: [{ name: 'zqfake-renamed' }] },
    });
    expect(unique.kind).toBe('follow');
    const multi = decideRenameFollow({
      actor,
      siteId: SITE,
      now: NOW,
      lookup: {
        status: 'candidates',
        platformMarksAsFormer: true,
        candidates: [{ name: 'zqfake-renamed' }, { name: 'zqfake-other' }],
      },
    });
    expect(multi.kind).toBe('confirmNeeded');
  });
});

describe('编号回填与冲突', () => {
  it('名字对上、老记录还没编号：回填 platformStableId', () => {
    const actor = streamerActor({
      identities: [{ siteId: SITE, current: 'zqfake-alpha', former: [], currentUrl: '', confirmedAt: NOW - 1000 }],
    });
    const result = plan([{ userName: 'zqfake-alpha', platformStableId: '70000001' }], [actor]);
    expect(result.stats.backfilled).toBe(1);
    expect(result.updates[0].after.identities?.[0].platformStableId).toBe('70000001');
  });

  it('同一用户名被另一个编号占着：不猜人，整条跳过计入 ambiguous', () => {
    const holder = streamerActor({
      id: 'stripchat-70000002',
      identities: [{ siteId: SITE, current: 'zqfake-alpha', former: [], currentUrl: '', confirmedAt: NOW - 1000, platformStableId: '70000002' }],
    });
    const result = plan([{ userName: 'zqfake-alpha', platformStableId: '70000001' }], [holder]);
    // 编号 70000001 查无此人 → 走建号？不：用户名撞上已有编号记录，按 ambiguous 拦下
    expect(result.stats.ambiguous).toBe(1);
    expect(result.creates).toHaveLength(0);
    expect(result.updates).toHaveLength(0);
  });

  it('只差大小写按同一个人处理：旧写法不进历史，当前名跟着页面走', () => {
    const actor = streamerActor();
    const result = plan([{ userName: 'ZQFake-Alpha', platformStableId: '70000001' }], [actor]);
    expect(result.stats.renamed).toBe(0);
    const identity = result.updates[0].after.identities?.[0];
    expect(identity?.current).toBe('ZQFake-Alpha');
    expect(identity?.former).toEqual([]);
  });

  it('只动归这个站点管的记录：JavDB 同名演员一个字都不碰', () => {
    const javdb = streamerActor({ id: '12345', source: 'javdb', name: 'zqfake-alpha' });
    const result = plan([{ userName: 'zqfake-alpha', platformStableId: '70000001' }], [javdb]);
    expect(result.updates).toHaveLength(0);
    expect(result.creates).toHaveLength(1);
    expect(result.creates[0].source).toBe(SITE);
    expect(result.creates[0].id).toBe(`${SITE}-70000001`);
  });

  it('新用户建全形状：内部编号由注入函数生成，favorited 缺省即已收藏', () => {
    const result = plan([{ userName: 'zqfake-newbie', platformStableId: '70000088', avatarUrl: 'https://img.fake-cdn.example/a/b/c.jpg' }], []);
    expect(result.stats.created).toBe(1);
    const created = result.creates[0];
    expect(created.id).toBe(`${SITE}-70000088`);
    expect(created.name).toBe('zqfake-newbie');
    expect(created.gender).toBe('unknown');
    expect(created.aliases).toEqual([]);
    expect(created.avatarUrl).toBe('https://img.fake-cdn.example/a/b/c.jpg');
    expect(created.identities?.[0].siteId).toBe(SITE);
    expect(created.favorited).toBeUndefined();
    expect(created.worksUrl).toBeUndefined();
    expect(created.details).toBeUndefined();
  });

  it('同编号的重复观测只处理一次；形状不对的编号（非纯数字）不进身份字段', () => {
    const filler = Array.from({ length: 8 }, (_unused, index) => ({
      userName: `zqfake-fill-${index}`,
      platformStableId: String(70000500 + index),
    }));
    const result = plan([
      { userName: 'zqfake-newbie', platformStableId: '70000088' },
      { userName: 'zqfake-newbie-2', platformStableId: '70000088' },
      ...filler,
      { userName: 'zqfake-junk', platformStableId: 'not-numeric' },
    ], []);
    // 去重后 10 条：88 一条、填充八条、形状坏的编号按缺编号处理（1/10 恰好卡在上限内）
    expect(result.trusted).toBe(true);
    expect(result.stats.created).toBe(10);
    const ids = result.creates.map(rec => rec.identities?.[0].platformStableId).filter(Boolean);
    expect(ids).toHaveLength(9);
    expect(ids).toContain('70000088');
    expect(result.stats.missingStableId).toBe(1);
  });
});

describe('防污染闸：缺编号占比过高整轮不落笔', () => {
  it('默认上限 10%：一半条目缺编号 ⇒ 不可信，creates/updates 清空，统计照常给', () => {
    expect(DEFAULT_STABLE_ID_MISSING_RATIO_LIMIT).toBe(0.1);
    const observed: ObservedFollow[] = [
      { userName: 'zqfake-a1', platformStableId: '70000101' },
      { userName: 'zqfake-a2', platformStableId: '70000102' },
      { userName: 'zqfake-a3', platformStableId: '70000103' },
      { userName: 'zqfake-a4', platformStableId: '70000104' },
      { userName: 'zqfake-b1' },
      { userName: 'zqfake-b2' },
    ];
    const result = plan(observed, []);
    expect(result.trusted).toBe(false);
    expect(result.refusal).toBe('stable-scarcity');
    expect(result.creates).toEqual([]);
    expect(result.updates).toEqual([]);
    expect(result.stats.missingStableId).toBe(2);
    expect(result.stats.missingStableIdRatio).toBeCloseTo(2 / 6);
  });

  it('刚好卡在上限内（10%）⇒ 可信；上限可注入放宽', () => {
    const observed: ObservedFollow[] = Array.from({ length: 10 }, (_unused, index) => index === 0
      ? { userName: 'zqfake-missing' }
      : { userName: `zqfake-ok-${index}`, platformStableId: String(70000200 + index) });
    expect(plan(observed, []).trusted).toBe(true);
    const heavy: ObservedFollow[] = Array.from({ length: 5 }, (_unused, index) => index < 2
      ? { userName: `zqfake-none-${index}` }
      : { userName: `zqfake-fine-${index}`, platformStableId: String(70000300 + index) });
    expect(plan(heavy, []).trusted).toBe(false);
    expect(plan(heavy, [], { stableIdMissingRatioLimit: 0.5 }).trusted).toBe(true);
  });
});

describe('计划与落笔分离（apply:false = 只报数）', () => {
  it('不调 apply 就一个写请求都没有；plan 只是数字与记录形状', () => {
    const upsert = vi.fn(async () => {});
    const result = plan([
      { userName: 'zqfake-alpha-renamed', platformStableId: '70000001' },
      { userName: 'zqfake-newbie', platformStableId: '70000088' },
    ], [streamerActor()]);
    expect(result.stats.renamed).toBe(1);
    expect(result.stats.created).toBe(1);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('apply 按计划写：新建 + 更新一起走注入的 upsert；不可信的计划一个写都不发', async () => {
    const upsert = vi.fn(async () => {});
    const good = plan([
      { userName: 'zqfake-alpha-renamed', platformStableId: '70000001' },
      { userName: 'zqfake-newbie', platformStableId: '70000088' },
    ], [streamerActor()]);
    const applied = await applyStreamerFollowPlan(good, { upsertActor: upsert });
    expect(applied).toEqual({ refused: false, written: 2 });
    expect(upsert).toHaveBeenCalledTimes(2);

    const bad = plan([
      { userName: 'zqfake-x1' },
      { userName: 'zqfake-x2' },
      { userName: 'zqfake-x3', platformStableId: '70000401' },
      { userName: 'zqfake-x4', platformStableId: '70000402' },
    ], []);
    expect(bad.trusted).toBe(false);
    const refused = await applyStreamerFollowPlan(bad, { upsertActor: upsert });
    expect(refused).toEqual({ refused: true, written: 0 });
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('没有任何变化的轮次：计划为空、unchanged 计数到位', () => {
    const actor = streamerActor({
      identities: [{ siteId: SITE, current: 'zqfake-alpha', former: [], currentUrl: 'https://www.stripchat.com/zqfake-alpha', confirmedAt: NOW - 1000, platformStableId: '70000001' }],
    });
    const result = plan([{ userName: 'zqfake-alpha', platformStableId: '70000001', profileUrl: 'https://www.stripchat.com/zqfake-alpha' }], [actor]);
    expect(result.updates).toHaveLength(0);
    expect(result.creates).toHaveLength(0);
    expect(result.stats.unchanged).toBe(1);
  });
});
