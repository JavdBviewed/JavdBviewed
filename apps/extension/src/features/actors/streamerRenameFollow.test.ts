/**
 * @file streamerRenameFollow.test.ts
 * @description 主播改名跟随状态机：唯一命中自动跟随、多候选/对不上交人确认、失败退避不猜测
 * @module features/actors
 *
 * 反查结果由参数注入，本文件不碰任何页面结构。
 */
import { describe, expect, it } from 'vitest';
import {
  applyConfirmedRename,
  applyRenameFollow,
  decideRenameFollow,
  canLookupRename,
  createRenameLookupBudget,
  DEFAULT_RENAME_DAILY_LOOKUP_LIMIT,
  DEFAULT_RENAME_BACKOFF_MS,
  recordRenameLookup,
  renameDayKey,
} from './streamerRenameFollow';
import type { ActorRecord } from '../../types';

const NOW = 1_760_000_000_000;
const SITE = 'stripchat';

function streamer(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'actor-internal-7',
    name: 'oldbie',
    source: SITE,
    aliases: ['老艺名'],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://zh.stripchat.com/oldbie',
    createdAt: 1,
    updatedAt: 1,
    identities: [{
      siteId: SITE,
      current: 'oldbie',
      former: ['firstbie'],
      currentUrl: 'https://zh.stripchat.com/oldbie',
      confirmedAt: NOW - 1000,
    }],
    ...over,
  };
}

describe('改名跟随：自动跟随', () => {
  it('唯一候选且平台标注旧名 → 旧名进历史、当前名换新、确认时间刷新', () => {
    const actor = streamer();

    const outcome = decideRenameFollow({
      actor,
      siteId: SITE,
      now: NOW,
      lookup: {
        status: 'candidates',
        candidates: [{ name: 'newbie', url: 'https://zh.stripchat.com/newbie' }],
        platformMarksAsFormer: true,
      },
    });

    expect(outcome.kind).toBe('follow');
    if (outcome.kind !== 'follow') return;
    expect(outcome.identity.current).toBe('newbie');
    expect(outcome.identity.former).toEqual(['firstbie', 'oldbie']);
    expect(outcome.identity.confirmedAt).toBe(NOW);
    expect(outcome.identity.currentUrl).toBe('https://zh.stripchat.com/newbie');
  });

  it('落数据后内部编号不变、条目不多出来、艺名列表不被历史名污染', () => {
    const actor = streamer();
    const outcome = decideRenameFollow({
      actor,
      siteId: SITE,
      now: NOW,
      lookup: {
        status: 'candidates',
        candidates: [{ name: 'newbie', url: 'https://zh.stripchat.com/newbie', platformStableId: '8899' }],
        platformMarksAsFormer: true,
      },
    });

    const { actor: updated, applied } = applyRenameFollow(actor, outcome, NOW);

    expect(applied).toBe(true);
    expect(updated.id).toBe('actor-internal-7');
    expect(updated.name).toBe('newbie');
    expect(updated.profileUrl).toBe('https://zh.stripchat.com/newbie');
    expect(updated.identities).toHaveLength(1);
    expect(updated.identities?.[0]?.platformStableId).toBe('8899');
    // 历史 ID 只进 identities.former，不进搜索用的 aliases
    expect(updated.aliases).toEqual(['老艺名']);
    expect(updated.identities?.[0]?.former).toContain('oldbie');
  });

  it('已有同样历史名时不重复堆叠', () => {
    const actor = streamer({
      identities: [{ siteId: SITE, current: 'oldbie', former: ['oldbie2', 'firstbie'], currentUrl: 'u', confirmedAt: 1 }],
    });

    const outcome = decideRenameFollow({
      actor,
      siteId: SITE,
      now: NOW,
      lookup: { status: 'candidates', candidates: [{ name: 'oldbie2' }], platformMarksAsFormer: true },
    });

    if (outcome.kind !== 'follow') {
      expect(outcome.kind).toBe('follow');
      return;
    }
    // 新当前名从历史里不再出现
    expect(outcome.identity.current).toBe('oldbie2');
    expect(outcome.identity.former).not.toContain('oldbie2');
    expect(outcome.identity.former).toEqual(['firstbie', 'oldbie']);
  });

  it('用户手动改过展示名 → 身份照改，展示名不被抢走', () => {
    const actor = streamer({ name: '我自己起的名字', manuallyEditedFields: ['name'] });

    const outcome = decideRenameFollow({
      actor,
      siteId: SITE,
      now: NOW,
      lookup: { status: 'candidates', candidates: [{ name: 'newbie', url: 'u2' }], platformMarksAsFormer: true },
    });
    const { actor: updated } = applyRenameFollow(actor, outcome, NOW);

    expect(updated.name).toBe('我自己起的名字');
    expect(updated.identities?.[0]?.current).toBe('newbie');
  });
});

describe('改名跟随：交人确认', () => {
  it('多候选 → 不改动数据，产生待确认项', () => {
    const actor = streamer();

    const outcome = decideRenameFollow({
      actor,
      siteId: SITE,
      now: NOW,
      lookup: {
        status: 'candidates',
        candidates: [{ name: 'newbie' }, { name: 'otherbie' }],
        platformMarksAsFormer: true,
      },
    });

    expect(outcome.kind).toBe('confirmNeeded');
    if (outcome.kind !== 'confirmNeeded') return;
    expect(outcome.review.reason).toBe('multipleCandidates');
    expect(outcome.review.candidates).toHaveLength(2);
    expect(outcome.review.staleName).toBe('oldbie');
    // 数据一个字段没动
    expect(applyRenameFollow(actor, outcome, NOW).applied).toBe(false);
    expect(actor.identities?.[0]?.current).toBe('oldbie');
  });

  it('唯一候选但平台没标注这是他的历史 ID → 待确认，不自动改', () => {
    const outcome = decideRenameFollow({
      actor: streamer(),
      siteId: SITE,
      now: NOW,
      lookup: { status: 'candidates', candidates: [{ name: 'newbie' }], platformMarksAsFormer: false },
    });

    expect(outcome.kind).toBe('confirmNeeded');
    if (outcome.kind !== 'confirmNeeded') return;
    expect(outcome.review.reason).toBe('notMarkedAsFormer');
  });

  it('点确认后按选中候选落数据，历史名不丢', () => {
    const actor = streamer();
    const review = {
      actorId: actor.id,
      siteId: SITE,
      staleName: 'oldbie',
      reason: 'multipleCandidates' as const,
      candidates: [{ name: 'newbie', url: 'https://zh.stripchat.com/newbie' }, { name: 'otherbie', url: 'u' }],
      foundAt: NOW,
    };

    const { actor: updated, applied } = applyConfirmedRename(actor, review, 'otherbie', NOW);

    expect(applied).toBe(true);
    expect(updated.identities?.[0]?.current).toBe('otherbie');
    expect(updated.identities?.[0]?.former).toEqual(['firstbie', 'oldbie']);
    expect(updated.id).toBe(actor.id);
  });

  it('候选名不在列表里 → 什么都不改', () => {
    const actor = streamer();
    const review = {
      actorId: actor.id,
      siteId: SITE,
      staleName: 'oldbie',
      reason: 'multipleCandidates' as const,
      candidates: [{ name: 'newbie' }],
      foundAt: NOW,
    };

    const { applied } = applyConfirmedRename(actor, review, 'ghost', NOW);

    expect(applied).toBe(false);
    expect(actor.identities?.[0]?.current).toBe('oldbie');
  });
});

describe('改名跟随：失败退避', () => {
  it('反查请求失败 → 记一次失败并给出下次时间，不改数据', () => {
    const actor = streamer();

    const outcome = decideRenameFollow({
      actor,
      siteId: SITE,
      now: NOW,
      priorFailures: 1,
      lookup: { status: 'unavailable', reason: '请求超时' },
    });

    expect(outcome.kind).toBe('backoff');
    if (outcome.kind !== 'backoff') return;
    expect(outcome.failures).toBe(2);
    expect(outcome.retryAt).toBe(NOW + 2 * DEFAULT_RENAME_BACKOFF_MS);
    expect(applyRenameFollow(actor, outcome, NOW).applied).toBe(false);
    expect(actor.identities?.[0]?.current).toBe('oldbie');
  });

  it('搜不到任何结果 → 同样按失败退避，不猜测', () => {
    const outcome = decideRenameFollow({
      actor: streamer(),
      siteId: SITE,
      now: NOW,
      lookup: { status: 'noResult' },
    });
    expect(outcome.kind).toBe('backoff');
  });

  it('退避时长可注入，调用方能收紧频率', () => {
    const outcome = decideRenameFollow({
      actor: streamer(),
      siteId: SITE,
      now: NOW,
      backoffMs: 1000,
      lookup: { status: 'unavailable' },
    });
    if (outcome.kind !== 'backoff') {
      expect(outcome.kind).toBe('backoff');
      return;
    }
    expect(outcome.retryAt).toBe(NOW + 1000);
  });
});

describe('反查配额：每轮每个失效身份最多一次 + 当天总量', () => {
  it('默认日上限是 60，但可以注入别的值（不写死）', () => {
    expect(DEFAULT_RENAME_DAILY_LOOKUP_LIMIT).toBe(60);
    const budget = { queriedThisRound: [], usedToday: 60, dayKey: renameDayKey(NOW) };
    expect(canLookupRename(budget, 'live-1', NOW)).toBe(false);
    expect(canLookupRename(budget, 'live-1', NOW, 200)).toBe(true);
  });

  it('同一轮里同一个失效身份只查一次，换个身份照查', () => {
    let budget = createRenameLookupBudget(NOW);
    expect(canLookupRename(budget, 'live-1', NOW)).toBe(true);

    budget = recordRenameLookup(budget, 'live-1', NOW);

    expect(canLookupRename(budget, 'live-1', NOW)).toBe(false);
    expect(canLookupRename(budget, 'live-2', NOW)).toBe(true);
  });

  it('新一轮重新开始：换个预算对象就能再查同一个身份', () => {
    const roundOne = recordRenameLookup(createRenameLookupBudget(NOW), 'live-1', NOW);
    expect(canLookupRename(roundOne, 'live-1', NOW)).toBe(false);

    const roundTwo = createRenameLookupBudget(NOW + 60_000);

    expect(canLookupRename(roundTwo, 'live-1', NOW + 60_000)).toBe(true);
  });

  it('换天自动清零，不必谁去做过期清理', () => {
    const yesterday = { queriedThisRound: ['live-1'], usedToday: 60, dayKey: renameDayKey(NOW - 24 * 60 * 60 * 1000) };

    expect(canLookupRename(yesterday, 'live-1', NOW)).toBe(true);
    expect(recordRenameLookup(yesterday, 'live-1', NOW).usedToday).toBe(1);
  });

  it('记一次就占一次额度，用满当天就不再查', () => {
    let budget = createRenameLookupBudget(NOW);
    for (let index = 0; index < 3; index += 1) {
      budget = recordRenameLookup(budget, `live-${index}`, NOW);
    }

    expect(budget.usedToday).toBe(3);
    expect(canLookupRename(budget, 'live-new', NOW, 3)).toBe(false);
  });

  it('记录不改入参（调用方可以放心复用旧配额）', () => {
    const before = createRenameLookupBudget(NOW);

    recordRenameLookup(before, 'live-1', NOW);

    expect(before.queriedThisRound).toEqual([]);
    expect(before.usedToday).toBe(0);
  });
});
