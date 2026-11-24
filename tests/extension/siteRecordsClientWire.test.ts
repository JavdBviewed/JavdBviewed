/**
 * @file siteRecordsClientWire.test.ts
 * @description 番号库站点记录消息的**真实线形**契约：SITE_MOVIE 写侧一律平铺 { type, ref, … }，
 *              只读消息型仍走 { type, payload } 信封（各自由自己的处理器按 type 接，不经 parseSiteMovieRequest）。
 *              钉住这条是因为背景路由把消息原样交给 parseSiteMovieRequest，而它只认平铺：
 *              顶层读 type/ref，并把未登记的键判「影片参数无效」——信封形必然失败（2026-11-25 真容器实测）。
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbClientMock = vi.hoisted(() => ({ ensureBackgroundReady: vi.fn(() => Promise.resolve()) }));
vi.mock('../../apps/extension/src/dashboard/dbClient', () => dbClientMock);

import {
  deleteSiteMovieRecord,
  fetchSiteMovieRecords,
  setSiteMovieFavorite,
  setSiteMovieStatus,
} from '../../apps/extension/src/dashboard/tabs/records/siteRecordsClient';

const REF = { siteId: 'javbus', kind: 'movie', externalId: 'ABCD-123' };

/** 替身 sendMessage：记录发出去的消息原样对象，并同步回一个成功响应。 */
function captureSent(reply: Record<string, unknown>): unknown[] {
  const sent: unknown[] = [];
  const runtime = (globalThis as any).chrome.runtime;
  runtime.sendMessage = (message: unknown, callback: (response: unknown) => void) => {
    sent.push(message);
    runtime.lastError = undefined;
    callback(reply);
  };
  return sent;
}

beforeEach(() => {
  dbClientMock.ensureBackgroundReady.mockImplementation(() => Promise.resolve());
});

describe('番号库站点记录的消息线形', () => {
  it('状态写发平铺消息：顶层带 type/ref/status/expectedBindingRevision，且不含 payload 键', async () => {
    const sent = captureSent({ success: true, movie: { key: 'k1' } });
    await setSiteMovieStatus(REF as any, 'want', 0);
    expect(sent).toHaveLength(1);
    const message = sent[0] as Record<string, unknown>;
    expect(message.type).toBe('SITE_MOVIE:SET_STATUS');
    expect(message.ref).toEqual(REF);
    expect(message.status).toBe('want');
    expect(message.expectedBindingRevision).toBe(0);
    expect('payload' in message).toBe(false);
  });

  it('收藏写同样平铺，isFavorite 在顶层', async () => {
    const sent = captureSent({ success: true, movie: { key: 'k1' } });
    await setSiteMovieFavorite(REF as any, true, 4);
    const message = sent[0] as Record<string, unknown>;
    expect(message.type).toBe('SITE_MOVIE:SET_FAVORITE');
    expect(message.isFavorite).toBe(true);
    expect(message.expectedBindingRevision).toBe(4);
    expect('payload' in message).toBe(false);
  });

  it('删除只带 type/ref 两个键（多传键会被解析器拒绝）', async () => {
    const sent = captureSent({ success: true });
    await deleteSiteMovieRecord(REF as any);
    const message = sent[0] as Record<string, unknown>;
    expect(Object.keys(message).sort()).toEqual(['ref', 'type']);
    expect(message.type).toBe('SITE_MOVIE:DELETE');
  });

  it('只读扫描仍发信封形，且写侧修复不得顺手改掉它', async () => {
    const sent = captureSent({ success: true, records: [], truncated: false });
    await fetchSiteMovieRecords();
    expect(sent[0]).toEqual({ type: 'SITE_MOVIE:SCAN', payload: {} });
  });

  it('写侧失败要把背景给出的原因抛出去，不能静默', async () => {
    captureSent({ success: false, error: '关联已变化，请重新读取后操作' });
    await expect(setSiteMovieStatus(REF as any, 'want', 9)).rejects.toThrow('关联已变化，请重新读取后操作');
  });
});
