/**
 * @file siteFieldComparison.test.ts
 * @description 各站取值读取链路（番号库页那块对照的读取段）：只发两条现成消息、每站取最近一份、
 *              单站失败不拖垮整段、同一番号一次会话只读一串
 * @module apps/dashboard/components
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSiteFieldComparison, readSiteFieldComparison, SITE_ROW_LIMIT } from './siteFieldComparison';
import type { SourceMovieReadResponse } from '../../../shared/protocols/sourceMovieQuery';

type Sent = { type: string; [key: string]: unknown };

function queryPage(items: Array<{ siteId: string; externalId?: string; key?: string; observedAt?: number }>) {
  return {
    success: true,
    page: {
      items: items.map((item, index) => ({
        key: item.key ?? `key-${item.siteId}`,
        ref: { siteId: item.siteId, kind: 'movie' as const, externalId: item.externalId ?? 'ABC-001' },
        localeHint: 'und', revision: 1, observedAt: item.observedAt ?? index + 1, code: 'ABC-001', title: `${item.siteId} title`,
      })),
      nextCursor: null,
    },
  } satisfies SourceMovieReadResponse;
}

function projection(siteId: string, overrides: Record<string, unknown> = {}): SourceMovieReadResponse {
  const key = `key-${siteId}`;
  const candidate = (value: unknown, coverage: 'complete' | 'partial' = 'complete') => ({ value, coverage, sources: [{ key, ref: { siteId, kind: 'movie' as const, externalId: 'ABC-001' }, sourceUrl: `https://${siteId}.example/ABC-001`, localeHint: 'und', coverage }] });
  return {
    success: true,
    projection: {
      anchorKey: key, basis: 'same-source', members: [{ siteId, kind: 'movie', externalId: 'ABC-001' }], sourceCount: 1,
      fields: {
        title: { selected: candidate('Synthetic title'), candidates: [candidate('Synthetic title')], hasDifferences: false },
        actors: { selected: candidate([{ ref: { siteId, kind: 'actor', externalId: 'a1' }, name: '合成演员', url: `https://${siteId}.example/actor/a1` }]), candidates: [candidate([{ ref: { siteId, kind: 'actor', externalId: 'a1' }, name: '合成演员', url: `https://${siteId}.example/actor/a1` }])], hasDifferences: false },
        publishers: { selected: candidate([{ ref: { siteId, kind: 'publisher', externalId: 'p1' }, name: '合成发行', url: `https://${siteId}.example/publisher/p1` }]), candidates: [candidate([{ ref: { siteId, kind: 'publisher', externalId: 'p1' }, name: '合成发行', url: `https://${siteId}.example/publisher/p1` }])], hasDifferences: false },
        coverUrl: { selected: candidate(`https://${siteId}.example/cover.jpg`), candidates: [candidate(`https://${siteId}.example/cover.jpg`)], hasDifferences: false },
      },
      ...overrides,
    },
  } as SourceMovieReadResponse;
}

beforeEach(() => clearSiteFieldComparison());

describe('点一次查询的读取', () => {
  it('一条整库检索加每站一条读取，取值落在自己站上', async () => {
    const sent: Sent[] = [];
    const send = vi.fn(async (message: Sent) => {
      sent.push(message);
      if (message.type === 'SOURCE_MOVIE:QUERY') return queryPage([{ siteId: 'javbus' }, { siteId: 'missav' }]);
      return projection(String(message.key).replace('key-', ''));
    });
    const result = await readSiteFieldComparison('ABC-001', send);
    expect(sent.map(message => message.type)).toEqual(['SOURCE_MOVIE:QUERY', 'SOURCE_MOVIE:PROJECT', 'SOURCE_MOVIE:PROJECT']);
    expect(sent[0]).toEqual({ type: 'SOURCE_MOVIE:QUERY', query: 'abc-001', siteId: '', limit: 25 });
    expect(sent.slice(1).map(message => message.key)).toEqual(['key-javbus', 'key-missav']);
    expect(result.rows.map(row => row.site)).toEqual(['JavBus', 'MissAV']);
    expect(result.rows[0]).toMatchObject({ siteId: 'javbus', title: 'Synthetic title', actors: '合成演员', publisher: '合成发行', cover: '存了封面', coverUrl: 'https://javbus.example/cover.jpg', error: '' });
    expect(result.rows[0]?.record).toContain('只有这一站自己的记录');
    expect(result.omitted).toBe(0);
    expect(result.requests).toBe(3);
  });

  it('同一站点的多个页面版本只读最近保存的那一份', async () => {
    const keys: unknown[] = [];
    const send = vi.fn(async (message: Sent) => {
      if (message.type === 'SOURCE_MOVIE:QUERY') return queryPage([{ siteId: 'javbus', key: 'key-javbus-old', observedAt: 10 }, { siteId: 'javbus', key: 'key-javbus-new', observedAt: 20 }]);
      keys.push(message.key);
      return { success: true, projection: null };
    });
    await readSiteFieldComparison('ABC-001', send);
    expect(keys).toEqual(['key-javbus-new']);
  });

  it('超出并排上限只读前若干站，并说明还剩几站没读', async () => {
    const sites = Array.from({ length: SITE_ROW_LIMIT + 3 }, (_, index) => ({ siteId: `site${String(index).padStart(2, '0')}` }));
    const send = vi.fn(async (message: Sent) => (message.type === 'SOURCE_MOVIE:QUERY' ? queryPage(sites) : { success: true, projection: null }));
    const result = await readSiteFieldComparison('ABC-001', send);
    expect(result.rows).toHaveLength(SITE_ROW_LIMIT);
    expect(result.omitted).toBe(3);
  });

  it('单站读取失败留下原因，其它站照常给出', async () => {
    const send = vi.fn(async (message: Sent): Promise<SourceMovieReadResponse> => {
      if (message.type === 'SOURCE_MOVIE:QUERY') return queryPage([{ siteId: 'javbus' }, { siteId: 'missav' }]);
      if (message.key === 'key-javbus') return { success: false, error: '来源资料读取失败，请重新搜索或重试' };
      return projection('missav');
    });
    const result = await readSiteFieldComparison('ABC-001', send);
    expect(result.rows.find(row => row.siteId === 'javbus')?.error).toBe('来源资料读取失败，请重新搜索或重试');
    expect(result.rows.find(row => row.siteId === 'missav')?.title).toBe('Synthetic title');
  });

  it('锚点对不上时不拿别人的值当这一站的', async () => {
    const send = vi.fn(async (message: Sent) => {
      if (message.type === 'SOURCE_MOVIE:QUERY') return queryPage([{ siteId: 'javbus' }]);
      return projection('javbus', { anchorKey: 'key-somebody-else' });
    });
    const result = await readSiteFieldComparison('ABC-001', send);
    expect(result.rows[0]).toMatchObject({ title: '', error: '读回来的来源对不上这一站，这次先不用' });
  });

  it('整库检索被拒时抛出后台原话，界面据此留说明', async () => {
    const send = vi.fn(async () => ({ success: false, error: '来源资料只能在扩展自己的界面里查看' }) as SourceMovieReadResponse);
    await expect(readSiteFieldComparison('ABC-001', send)).rejects.toThrow('各站记录没能读出来：来源资料只能在扩展自己的界面里查看');
  });

  it('同一番号重复查询不再发这一串请求；清掉缓存后才重读', async () => {
    const send = vi.fn(async (message: Sent) => (message.type === 'SOURCE_MOVIE:QUERY' ? queryPage([{ siteId: 'javbus' }]) : projection('javbus')));
    await readSiteFieldComparison('ABC-001', send);
    await readSiteFieldComparison('abc-001 ', send);
    expect(send).toHaveBeenCalledTimes(2);
    const failing = vi.fn(async (): Promise<SourceMovieReadResponse> => ({ success: false, error: '来源资料只能在扩展自己的界面里查看' }));
    await expect(readSiteFieldComparison('ZZZ-999', failing)).rejects.toThrow();
    await expect(readSiteFieldComparison('ZZZ-999', failing)).rejects.toThrow();
    expect(failing).toHaveBeenCalledTimes(1);
    clearSiteFieldComparison('ZZZ-999');
    await expect(readSiteFieldComparison('ZZZ-999', failing)).rejects.toThrow();
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('没拿到番号时不发任何请求', async () => {
    const send = vi.fn(async () => queryPage([]));
    await expect(readSiteFieldComparison('   ', send)).rejects.toThrow('这一页没给出番号，没法比各站记录');
    expect(send).not.toHaveBeenCalled();
  });
});
