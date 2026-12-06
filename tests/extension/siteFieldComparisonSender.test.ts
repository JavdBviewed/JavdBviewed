/**
 * @file siteFieldComparisonSender.test.ts
 * @description 发送方合规对照：各站对照这条链在 Dashboard 顶层读得到，在原站内容页第一条消息就被挡
 * @module tests/extension
 *
 * 立约原因（12-07 换宿主的唯一目的）：上一版把这块接在原站详情页的折叠区上，实测一条数据都读不出来——
 * 后台的发送方校验只认同扩展自己的 Dashboard 顶层页面，内容页发 `SOURCE_MOVIE:QUERY` 直接回
 * 「来源资料只能在扩展自己的界面里查看」，一次库读都不发生。这条差别此前只写在调研里，没有用例钉住，
 * 于是"接在哪个页面"这件事全靠人记。本文件把两侧的实际结果钉成文字：
 * 同一份读取代码、同一串消息，宿主不同就一边读得到、一边一条都读不到。
 *
 * 它与 `sourceProjectionSender.test.ts` 不重复：那把锁只看单条 PROJECT 消息被不被拒（既有锁，判据不放宽）；
 * 这里跑的是对照真正发出去的那一串（检索 + 每站一条读取），并核对「被挡时一次库读都没发生」。
 *
 * 拦得住：有人以为内容页也能读、把这块搬回内容页；有人放宽 `dashboardSender.ts`（本文件会同批变红）；
 * 拦不住：真浏览器里宿主 URL 与 frameId 的实际形状（那由 tests/extension-e2e/siteFieldComparisonRecords.spec.ts 的读数兜住）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/storage/sourceProjectionStore', () => ({ readSourceProjectionMembers: read }));
vi.mock('../../apps/extension/src/platform/storage/sourceMovieStore', () => ({
  querySourceMovies: query,
  readSourceMovieIdentityContext: vi.fn(async () => ({ head: null, heads: [] })),
}));

import { handleSourceMovieRead } from '../../apps/extension/src/apps/background/sourceMovieReadHandler';
import { readSiteFieldComparison, clearSiteFieldComparison } from '../../apps/extension/src/apps/dashboard/components/siteFieldComparison';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';

const code = 'ABC-001';
const javbusHead = sourceBackupFixture('javbus').sourceHeads[0];
const javdbHead = sourceBackupFixture('javdb').sourceHeads[0];
const javbusKey = javbusHead.key;
const javdbKey = javdbHead.key;
/** 对照真正会发的那一串：一条整库检索 + 每站一条读取。 */
const sendFrom = (sender: chrome.runtime.MessageSender) => async (message: { type: string; [key: string]: unknown }) =>
  handleSourceMovieRead(message, sender);
/** 原站内容页发送方：同扩展、顶层 frame、发送页是被适配站点的详情页。 */
const contentSender = (): chrome.runtime.MessageSender => ({ id: chrome.runtime.id, frameId: 0, url: `https://www.javbus.com/${code}`, tab: { id: 7 } as chrome.tabs.Tab });
/** Dashboard 顶层发送方：对照挂载所在的宿主。 */
const dashboardSender = (): chrome.runtime.MessageSender => ({ id: chrome.runtime.id, frameId: 0, url: chrome.runtime.getURL('dashboard/dashboard.html') });

function pageOf(siteId: string, key: string) {
  return { items: [{ key, ref: { siteId, kind: 'movie' as const, externalId: code }, localeHint: 'und', revision: 1, observedAt: 1, code, title: `${siteId} 列表页标题` }], nextCursor: null };
}
/** 成员读取替身给的是 `readSourceProjectionMembers` 的回件形状；字段选择仍走真的 `projectSourceFields`。 */
function groupOf(head: typeof javbusHead) {
  return { head, members: [head.ref], heads: [head], conflicts: [], basis: 'same-source' as const };
}

beforeEach(() => {
  clearSiteFieldComparison();
  query.mockReset();
  read.mockReset();
});

describe('各站对照的发送方合规', () => {
  it('Dashboard 顶层：这一串读得到各站取值', async () => {
    query.mockImplementation(async () => pageOf('javbus', javbusKey));
    read.mockImplementation(async () => groupOf(javbusHead));
    const result = await readSiteFieldComparison(code, sendFrom(dashboardSender()));
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ siteId: 'javbus', site: 'JavBus', title: 'Synthetic complete title', cover: '没存封面', error: '' });
    expect(query).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('原站内容页：第一条消息就被挡，一次库读都不发生', async () => {
    await expect(readSiteFieldComparison(code, sendFrom(contentSender()))).rejects.toThrow('各站记录没能读出来：来源资料只能在扩展自己的界面里查看');
    expect(query).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('同一串消息、同一个后台：差别只在宿主，不在消息形状', async () => {
    query.mockImplementation(async () => pageOf('javdb', javdbKey));
    read.mockImplementation(async () => groupOf(javdbHead));
    const message = { type: 'SOURCE_MOVIE:QUERY', query: code.toLowerCase(), siteId: '', limit: 25 };
    const blocked = await handleSourceMovieRead(message, contentSender());
    const allowed = await handleSourceMovieRead(message, dashboardSender());
    expect(blocked).toEqual({ success: false, error: '来源资料只能在扩展自己的界面里查看' });
    expect(allowed.success).toBe(true);
  });
});
