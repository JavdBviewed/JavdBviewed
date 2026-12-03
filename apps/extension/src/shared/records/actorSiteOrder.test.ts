/**
 * @file actorSiteOrder.test.ts
 * @description 站点计数排序的唯一口径：JavDB 恒在第一位、其余逐字符按站点名排；
 *              `local` 并到 JavDB 那一行；没有 JavDB 计数时不凭空补一行；完全没有计数时回落到一行 JavDB。
 *              首页那排站名计数、演员库统计卡、来源站点名单三处共用这份口径（三处一致性的锁在
 *              `tests/regression/actorSiteCountsSingleSort.test.ts`）。
 * @module shared/records
 */
import { describe, expect, it } from 'vitest';
import {
  collectActorSourceSites,
  countActorsBySourceSite,
  orderActorSiteCounts,
} from './actorSource';

/** 把排序结果压成 "站点:计数" 序列，方便一眼看出口径差异 */
function line(bySite: Record<string, number> | undefined, fallbackCount?: number): string[] {
  return orderActorSiteCounts(bySite, fallbackCount).map(entry => `${entry.site}:${entry.count}`);
}

describe('orderActorSiteCounts 唯一排序口径', () => {
  it('JavDB 恒在第一位，其余站点逐字符按站点名排', () => {
    expect(line({ stripchat: 2, bongacams: 1, javdb: 7 })).toEqual([
      'javdb:7',
      'bongacams:1',
      'stripchat:2',
    ]);
  });

  it('顺序与键的写入顺序无关（同一份数据每次排得一样）', () => {
    const first: Record<string, number> = { javdb: 7, missav: 4, stripchat: 2, bongacams: 1 };
    // 同样的四个站、同样的四个数，只是对象里键的顺序倒过来写
    const second: Record<string, number> = { bongacams: 1, stripchat: 2, missav: 4, javdb: 7 };
    expect(line(second)).toEqual(line(first));
    expect(line(first)).toEqual(['javdb:7', 'bongacams:1', 'missav:4', 'stripchat:2']);
  });

  it('计数并列时不靠数字决定先后，仍按站点名排', () => {
    expect(line({ stripchat: 5, javdb: 5, missav: 5 })).toEqual([
      'javdb:5',
      'missav:5',
      'stripchat:5',
    ]);
  });

  it('计数为 0 的站点仍占一行（界面要显示 0，不是把这一站藏掉）', () => {
    expect(line({ javdb: 0, missav: 0 })).toEqual(['javdb:0', 'missav:0']);
  });

  it('只有别的站点时不凭空补一行 JavDB', () => {
    expect(line({ chaturbate: 3 })).toEqual(['chaturbate:3']);
  });

  it('local 不是站点：并进 JavDB 那一行，不单列', () => {
    expect(line({ javdb: 4, local: 2, stripchat: 1 })).toEqual(['javdb:6', 'stripchat:1']);
    expect(line({ local: 3 })).toEqual(['javdb:3']);
  });

  it('一条计数都没有时回落到一行 JavDB，数字取 fallbackCount', () => {
    expect(line({}, 2705)).toEqual(['javdb:2705']);
    expect(line(undefined, 2705)).toEqual(['javdb:2705']);
    expect(line(undefined)).toEqual(['javdb:0']);
  });

  it('计数缺失或不是有限数时按 0 计', () => {
    const ragged: Record<string, number> = { javdb: Number.NaN, stripchat: Infinity };
    expect(line(ragged)).toEqual(['javdb:0', 'stripchat:0']);
  });

  it('站点名两边的空白与空键按 resolveActorSource 归一，不出现第二个 JavDB 行', () => {
    expect(line({ ' javdb ': 3, stripchat: 1 })).toEqual(['javdb:3', 'stripchat:1']);
    expect(line({ '': 2, javdb: 3 })).toEqual(['javdb:5']);
  });

  it('未知站点（登记表里没有的）照样出现在名单里，不因为认不出就被丢掉', () => {
    expect(orderActorSiteCounts({ somefuture: 2, javdb: 1 }).map(entry => entry.site))
      .toEqual(['javdb', 'somefuture']);
  });
});

describe('来源站点名单沿用同一口径', () => {
  it('名单把 JavDB 放在第一位，即使库里一条 JavDB 记录也没有', () => {
    expect(collectActorSourceSites([{ source: 'chaturbate' }])).toEqual(['javdb', 'chaturbate']);
  });

  it('local 记录不额外造一项，与 JavDB 同一档', () => {
    const actors = [{ source: 'local' }, { source: 'javdb' }, { source: 'stripchat' }];
    expect(collectActorSourceSites(actors)).toEqual(['javdb', 'stripchat']);
    expect(countActorsBySourceSite(actors)).toEqual({ javdb: 2, stripchat: 1 });
  });

  it('空库里名单仍有 JavDB 这一项（默认视图不能是空的）', () => {
    expect(collectActorSourceSites([])).toEqual(['javdb']);
  });
});
