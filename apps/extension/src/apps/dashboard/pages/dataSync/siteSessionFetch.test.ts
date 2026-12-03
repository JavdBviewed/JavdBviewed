/**
 * @file siteSessionFetch.test.ts
 * @description 数据同步页「获取登录态」按钮：点了就走现成通道上传、当场发已有事件、三种结果各说各话
 * @module apps/dashboard/pages/dataSync
 *
 * 取数与上传都注入成假函数：这里钉的是**按钮的行为**——
 * ① 真的调了上传通道（不是只存本机）；② 完成后发的是这一页 12-01 就接通的现成事件；
 * ③④⑤ 三种结果的话术彼此不同、且不含登录态有效性的断言。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  describeSiteSessionFetch,
  fetchEverySiteSession,
  fetchOneSiteSession,
} from './siteSessionFetch';
import type { SiteSessionFetchResult } from '../../../../features/cloudSync/siteSessionVault';

function deps(results: Record<string, SiteSessionFetchResult>) {
  const fetched: Array<{ siteId?: string; siteIds?: string[]; cookieCount: number }> = [];
  const notFetched: Array<{ error: string }> = [];
  return {
    fetched,
    notFetched,
    value: {
      fetchSite: vi.fn(async (siteId: string): Promise<SiteSessionFetchResult> => results[siteId]),
      emitFetched: (payload: { siteId?: string; siteIds?: string[]; cookieCount: number }) => { fetched.push(payload); },
      emitNotFetched: (payload: { error: string }) => { notFetched.push(payload); },
      displayNameOf: (siteId: string) => ({ javdb: 'JavDB', javbus: 'JavBus', missav: 'MissAV', stripchat: 'StripChat' }[siteId] || siteId),
    },
  };
}

const FETCHED: SiteSessionFetchResult = { siteId: 'javdb', outcome: 'fetched', cookieCount: 3, host: 'javdb568.com' };
const ABSENT: SiteSessionFetchResult = { siteId: 'javbus', outcome: 'absent' };
const UNLISTED: SiteSessionFetchResult = { siteId: 'stripchat', outcome: 'unlisted', reconQuestions: ['登录态由哪个cookie名维持'] };
// 要上云但没登记的站点（清单里查不到这一站 → 按"要上云"处理）：这句才该催登记
const UNLISTED_NEEDED: SiteSessionFetchResult = { siteId: 'unknownsite', outcome: 'unlisted', reconQuestions: [] };
const FAILED: SiteSessionFetchResult = { siteId: 'missav', outcome: 'failed', reason: 'no-credentials' };

describe('获取登录态 · 点了就走现成通道', () => {
  it('一次点击 = 调一次取数上传（不是只在本机存一份）', async () => {
    const { value } = deps({ javdb: FETCHED });
    const text = await fetchOneSiteSession('javdb', value);

    expect(value.fetchSite).toHaveBeenCalledTimes(1);
    expect(text).toContain('JavDB');
    expect(text).toContain('3 项');
    expect(text).toContain('传上云端');
  });

  it('取到后当场发"同步完成"这条已有事件，界面据此重看数字', async () => {
    const { value, fetched, notFetched } = deps({ javdb: FETCHED });

    await fetchOneSiteSession('javdb', value);

    expect(fetched).toEqual([{ siteId: 'javdb', cookieCount: 3 }]);
    expect(notFetched).toEqual([]);
  });

  it('没取成也发一条已有事件（这一页要当场重看，不能等刷新页面）', async () => {
    const { value, fetched, notFetched } = deps({ javbus: ABSENT });

    await fetchOneSiteSession('javbus', value);

    expect(fetched).toEqual([]);
    expect(notFetched).toEqual([{ error: 'javbus-absent' }]);
  });
});

describe('获取登录态 · 三种结果分开如实说', () => {
  it('① 取到并上传：报条数', () => {
    expect(describeSiteSessionFetch(FETCHED, 'JavDB')).toBe('JavDB：已获取 3 项登录态，并传上云端');
  });

  it('② 浏览器里没有这些名字：说"请在该站点登录后再获取"', () => {
    expect(describeSiteSessionFetch(ABSENT, 'JavBus')).toBe('JavBus：这台浏览器里没有该站的登录态，请在该站点登录后再获取');
  });

  it('③ 这一站还没登记要取哪些：说"先补齐登记"，不含"登录后再获取"', () => {
    // 催登记只对"要上云但没登记"的站点成立
    expect(describeSiteSessionFetch(UNLISTED_NEEDED, '未知站点')).toBe('未知站点：这一站还没登记要取哪些登录态，先补齐登记');
  });

  it('③b 这一站本来不需要上传登录态：说清不需要，不许催登记', async () => {
    // 12-03 实测：StripChat 卡片上胶囊写着"登录态不上传"，按钮却回"先补齐登记"，两句互相打脸。
    // 真实按钮路径会去查登记表（stripchat 登记为不需要上云），所以话要说准。
    const { value } = deps({ stripchat: UNLISTED });
    const text = await fetchOneSiteSession('stripchat', value);
    expect(text).toBe('StripChat：这一站的登录态不需要传云端，数据在你已打开的页面里读取');
    expect(text).not.toContain('补齐登记');
  });

  it('②与③不共用一句话（把"没登记"糊成"没登录"就靠这条钉住）', () => {
    const absent = describeSiteSessionFetch(ABSENT, 'JavDB');
    const unlisted = describeSiteSessionFetch(UNLISTED_NEEDED, 'JavDB');
    expect(absent).not.toBe(unlisted);
    expect(unlisted).not.toContain('登录后再获取');
    expect(absent).not.toContain('还没登记');
  });

  it('④ 本机有但云端没收下：说清楚是上传没成，不是没有登录态', () => {
    const text = describeSiteSessionFetch(FAILED, 'MissAV');
    expect(text).toContain('没传上云端');
    expect(text).toContain('还没登录 Jav 助手的云端账号');
    expect(text).not.toContain('请在该站点登录后再获取');
  });

  it('三种话术都不下登录态有效性的结论', () => {
    for (const text of [
      describeSiteSessionFetch(FETCHED, 'JavDB'),
      describeSiteSessionFetch(ABSENT, 'JavBus'),
      describeSiteSessionFetch(UNLISTED, 'StripChat'),
      describeSiteSessionFetch(FAILED, 'MissAV'),
    ]) {
      for (const banned of ['有效', '失效', '凭据', '过期']) {
        expect(text).not.toContain(banned);
      }
    }
  });
});

describe('全部获取 · 逐站跑一遍再报总数', () => {
  it('按传入的站点清单逐站各取一次，不写死站点名', async () => {
    const { value, fetched } = deps({
      javdb: FETCHED,
      javbus: ABSENT,
      stripchat: UNLISTED,
      unknownsite: UNLISTED_NEEDED,
      missav: FAILED,
    });

    const text = await fetchEverySiteSession(['javdb', 'javbus', 'stripchat', 'unknownsite', 'missav'], value);

    expect(value.fetchSite).toHaveBeenCalledTimes(5);
    expect(text).toContain('1 站已获取并传上云端（共 3 项）');
    expect(text).toContain('1 站浏览器里没有该站登录态');
    // 「没登记」与「本来不需要上传」分开计数：混在一起会让人去补一个不该补的登记
    expect(text).toContain('1 站还没登记要取哪些登录态');
    expect(text).toContain('1 站本来就不需要上传登录态（数据在本机页面里读）');
    expect(text).toContain('1 站没传上云端');
    expect(fetched).toEqual([{ siteIds: ['javdb'], cookieCount: 3 }]);
  });

  it('一站都没取成：不发"完成"，发一条已有事件让界面照样重看', async () => {
    const { value, fetched, notFetched } = deps({ javbus: ABSENT, stripchat: UNLISTED });

    await fetchEverySiteSession(['javbus', 'stripchat'], value);

    expect(fetched).toEqual([]);
    expect(notFetched).toEqual([{ error: 'all-sessions-not-fetched' }]);
  });

  it('空清单不炸，也不谎报取到了东西', async () => {
    const { value, fetched, notFetched } = deps({});

    const text = await fetchEverySiteSession([], value);

    expect(value.fetchSite).not.toHaveBeenCalled();
    expect(text).toContain('0 站已获取并传上云端（共 0 项）');
    expect(notFetched).toEqual([{ error: 'all-sessions-not-fetched' }]);
    expect(fetched).toEqual([]);
  });
});
