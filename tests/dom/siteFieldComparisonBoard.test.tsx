/**
 * @file siteFieldComparisonBoard.test.tsx
 * @description 番号库页底部那块各站对照：只在点查询时读、同一番号不重发、切走切回不重发、
 *              单站失败不拖累其它站、读失败留后台原话并能重试、只有一站与一站都没有都说人话
 * @module tests/dom
 *
 * 立约原因（12-07）：这块换到 Dashboard 侧就是为了能读到东西，但它同时带来两个新风险：
 * 1. 番号库页每次筛选/翻页都要重渲染，读取若挂在渲染上，用户每点一次筛选就往整库检索塞一串；
 * 2. 这块住在 Dashboard 顶层，发送方合规了，界面却可能把「读不到」和「还没读」混成同一个空壳。
 * 本用例装的是 apps/extension/src/dashboard/partials/tabs/records.html 的真实骨架，
 * 走的是真正的挂载函数与真正的读取模块（只替掉 sendRuntimeMessage 一层），
 * 所以消息条数、节点位置、缺节点告警这些落点问题都会在这里露出来。
 *
 * MUTATION NOTES（12-07 变异验证读数，改动只落在工作区，跑完当场还原并复跑确认）：
 * - M1 把读取段 `readSiteRow` 里那条 `SOURCE_MOVIE:PROJECT` 换成"不发"→ 本文件 **7 条红**：
 *   「点查询之后每站给出自己的取值」红在消息序列（只剩一条检索）与取值断言（卡片取值全成"这一站没存…"）；
 *   「各站的取值各归各站」「封面只给链接」「只有一站的人话」「超过八站」「单站失败不拖累其它站」
 *   「整串失败留原话并能重试」跟着红，因为取值都来自那条逐站读取。
 *   同批：读取段用例红 5 条、发送方合规红 1 条、源码锁红 1 条（第三条消息名没了）。
 * - M2 把「点查询才读」改成「挂载即读」（在挂载 effect 里补一次查询）→ 本文件精确红 **1 条**：
 *   「挂上这块一条消息都不发」红在 `sentCount()` 由 0 变 3。
 *   「切走切回不再发这一串」这条 M2 拦不住——回显走的是同一番号的会话缓存，红不了，
 *   所以把这条改判据的活交给源码锁 `siteFieldComparisonReadDiscipline.test.ts`（M2 同批在那儿红）。
 *   原文与还原见交付正文。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import {
  hideSiteFieldComparison,
  mountSiteFieldComparison,
  SITE_FIELD_COMPARISON_MOUNT_ID,
  unmountSiteFieldComparison,
} from '../../apps/extension/src/apps/dashboard/components/mountSiteFieldComparison';
import { clearSiteFieldComparison } from '../../apps/extension/src/apps/dashboard/components/siteFieldComparison';
import type { SourceMovieReadResponse } from '../../apps/extension/src/shared/protocols/sourceMovieQuery';

const send = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: send }));

const RECORDS_PARTIAL_PATH = 'apps/extension/src/dashboard/partials/tabs/records.html';
type Sent = { type: string; [key: string]: unknown };

/** 一条整库检索的回件：每站一份来源标识。 */
function queryPage(sites: string[]): SourceMovieReadResponse {
  return {
    success: true,
    page: {
      items: sites.map((siteId, index) => ({
        key: `key-${siteId}`,
        ref: { siteId, kind: 'movie' as const, externalId: 'ABC-001' },
        localeHint: 'und', revision: 1, observedAt: index + 1, code: 'ABC-001', title: `${siteId} 列表页标题`,
      })),
      nextCursor: null,
    },
  };
}

/** 一条逐站读取的回件：这一站自己的取值，别站的值不掺进来。 */
function projection(siteId: string): SourceMovieReadResponse {
  const key = `key-${siteId}`;
  const candidate = (value: unknown) => ({
    value, coverage: 'complete' as const,
    sources: [{ key, ref: { siteId, kind: 'movie' as const, externalId: 'ABC-001' }, sourceUrl: `https://${siteId}.example/ABC-001`, localeHint: 'und', coverage: 'complete' as const }],
  });
  return {
    success: true,
    projection: {
      anchorKey: key, basis: 'same-source', members: [{ siteId, kind: 'movie', externalId: 'ABC-001' }], sourceCount: 1,
      fields: {
        title: { selected: candidate(`${siteId} 记的标题`), candidates: [candidate(`${siteId} 记的标题`)], hasDifferences: false },
        actors: { selected: candidate([{ ref: { siteId, kind: 'actor' as const, externalId: 'a1' }, name: `${siteId} 记的演员`, url: `https://${siteId}.example/actor/a1` }]), candidates: [candidate([{ ref: { siteId, kind: 'actor' as const, externalId: 'a1' }, name: `${siteId} 记的演员`, url: `https://${siteId}.example/actor/a1` }])], hasDifferences: false },
        publishers: { selected: candidate([{ ref: { siteId, kind: 'publisher' as const, externalId: 'p1' }, name: `${siteId} 记的发行`, url: `https://${siteId}.example/publisher/p1` }]), candidates: [candidate([{ ref: { siteId, kind: 'publisher' as const, externalId: 'p1' }, name: `${siteId} 记的发行`, url: `https://${siteId}.example/publisher/p1` }])], hasDifferences: false },
        coverUrl: { selected: candidate(`https://${siteId}.example/cover.jpg`), candidates: [candidate(`https://${siteId}.example/cover.jpg`)], hasDifferences: false },
      },
    },
  };
}

function block(): HTMLElement | null { return document.querySelector(`#${SITE_FIELD_COMPARISON_MOUNT_ID} [data-site-field-comparison]`); }
function sentTypes(): string[] { return send.mock.calls.map(([request]) => (request as Sent).type); }
function sentCount(): number { return send.mock.calls.length; }
function typeCode(value: string): void {
  const input = document.querySelector<HTMLInputElement>('[data-site-field-code]');
  if (!input) throw new Error('番号库页上找不到番号输入框');
  act(() => {
    // React 自己拦了 input.value 的 setter：直接赋值会被记成"值没变"，onChange 根本不触发。
    // 走原型上的原生 setter，再派 input 事件，才是一次真的用户输入。
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) throw new Error('拿不到 input.value 的原生 setter');
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function click(text: string): void {
  const button = Array.from(document.querySelectorAll('button')).find(node => node.textContent?.trim() === text) as HTMLButtonElement | undefined;
  if (!button) throw new Error(`番号库页上找不到按钮：${text}`);
  act(() => { button.click(); });
}
/** 让微任务与 React 调度落定。 */
async function flush(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 12; round++) await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  send.mockReset();
  send.mockImplementation(async (request: Sent) => {
    if (request.type === 'SOURCE_MOVIE:QUERY') return queryPage(['javbus', 'missav']);
    return projection(String(request.key).replace('key-', ''));
  });
  // 用番号库页的真实骨架，而不是临时造的容器：节点没在页面上就该红。
  document.body.innerHTML = readFileSync(path.resolve(process.cwd(), RECORDS_PARTIAL_PATH), 'utf8');
  clearSiteFieldComparison();
});

afterEach(() => {
  act(unmountSiteFieldComparison);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('番号库页的这块只在点查询时读', () => {
  it('挂上这块一条消息都不发，页面上只有输入框和一句说明', async () => {
    act(mountSiteFieldComparison);
    await flush();
    expect(block(), `番号库页上没有出现各站对照（节点 id ${SITE_FIELD_COMPARISON_MOUNT_ID}）`).not.toBeNull();
    expect(sentCount(), '刚挂上就发了消息：读取必须只在点查询时发生').toBe(0);
    expect(block()?.dataset.state).toBe('idle');
    expect(block()?.textContent).toContain('这一栏还没查过');
    expect(document.querySelector('[data-site-field-code]')).not.toBeNull();
  });

  it('点查询之后每站给出自己的取值，一条检索加每站一条读取', async () => {
    act(mountSiteFieldComparison);
    await flush();
    typeCode(' ABC-001 ');
    click('查询');
    await flush();
    expect(sentTypes()).toEqual(['SOURCE_MOVIE:QUERY', 'SOURCE_MOVIE:PROJECT', 'SOURCE_MOVIE:PROJECT']);
    expect(send.mock.calls[0]?.[0]).toEqual({ type: 'SOURCE_MOVIE:QUERY', query: 'abc-001', siteId: '', limit: 25 });
    expect(block()?.dataset.state).toBe('ready');
    const text = block()?.textContent ?? '';
    expect(text).toContain('各站记成什么');
    expect(text).toContain('查的是 ABC-001');
    expect(text).toContain('JavBus'); expect(text).toContain('MissAV');
    expect(text).toContain('javbus 记的标题'); expect(text).toContain('missav 记的标题');
    expect(text).toContain('javbus 记的演员'); expect(text).toContain('missav 记的发行');
    expect(text).toContain('只有这一站自己的记录');
    // 并排两栏，且各站卡片带站点标识可定位。
    const cards = Array.from(document.querySelectorAll('[data-site]'));
    expect(cards.map(node => (node as HTMLElement).dataset.site)).toEqual(['javbus', 'missav']);
  });

  it('各站的取值各归各站，不拿别站的胜出值顶替', async () => {
    send.mockImplementation(async (request: Sent) => {
      if (request.type === 'SOURCE_MOVIE:QUERY') return queryPage(['javbus', 'missav']);
      const siteId = String(request.key).replace('key-', '');
      if (siteId === 'missav') return { success: true, projection: null };
      return projection(siteId);
    });
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    const javbus = document.querySelector('[data-site="javbus"]')?.textContent ?? '';
    const missav = document.querySelector('[data-site="missav"]')?.textContent ?? '';
    expect(javbus).toContain('javbus 记的标题');
    expect(missav).toContain('这一站的资料已经不在库里了');
    expect(missav).not.toContain('javbus 记的标题');
  });

  it('封面只给一个待点击的链接，绝不自动加载原站图像', async () => {
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    expect(block()?.querySelectorAll('img')).toHaveLength(0);
    const link = document.querySelector('[data-site="javbus"] a') as HTMLAnchorElement;
    expect(link?.textContent).toBe('打开这站封面');
    expect(link?.getAttribute('href')).toBe('https://javbus.example/cover.jpg');
    expect(link?.target).toBe('_blank');
    expect(link?.rel).toContain('noopener');
  });
});

describe('番号库页这块的说话口径', () => {
  it('只有一站时说明其它站还没有记录', async () => {
    send.mockImplementation(async (request: Sent) => {
      if (request.type === 'SOURCE_MOVIE:QUERY') return queryPage(['javbus']);
      return projection('javbus');
    });
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    expect(block()?.textContent).toContain('只有 JavBus 记过这个番号；其它站还没有记录。');
  });

  it('一站都没有时说这个番号在各站都还没存过资料', async () => {
    send.mockImplementation(async (request: Sent) => (request.type === 'SOURCE_MOVIE:QUERY' ? queryPage([]) : projection('javbus')));
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    expect(sentCount()).toBe(1);
    expect(block()?.dataset.state).toBe('ready');
    expect(block()?.textContent).toContain('这个番号在各站都还没有存过资料。');
  });

  it('超过八站时说明还剩几站没读，不悄悄丢掉', async () => {
    const sites = Array.from({ length: 11 }, (_, index) => `site${String(index).padStart(2, '0')}`);
    send.mockImplementation(async (request: Sent) => (request.type === 'SOURCE_MOVIE:QUERY' ? queryPage(sites) : projection(String(request.key).replace('key-', ''))));
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    expect(document.querySelectorAll('[data-site]')).toHaveLength(8);
    expect(sentCount()).toBe(9);
    expect(block()?.textContent).toContain('还有 3 个站点的记录没列出来：一次最多并排看 8 站。');
  });

  it('空输入不发任何消息，只说该填什么', async () => {
    act(mountSiteFieldComparison);
    await flush();
    click('查询');
    await flush();
    expect(sentCount()).toBe(0);
    expect(block()?.dataset.state).toBe('failed');
    expect(block()?.textContent).toContain('先填一个番号，再点查询。');
  });
});

describe('番号库页这块的重复读与失败读', () => {
  it('同一番号重复点查询不再发这一串请求', async () => {
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    const afterFirst = sentCount();
    click('查询');
    await flush();
    click('查询');
    await flush();
    expect(sentCount(), '重复点查询不该反复撞整库检索').toBe(afterFirst);
    expect(block()?.textContent).toContain('各站记成什么');
  });

  it('切走再切回不再发这一串，上一次查到的对照直接回显', async () => {
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    const afterFirst = sentCount();
    act(hideSiteFieldComparison);
    await flush();
    expect(document.querySelector('[data-site-field-comparison]'), '切走之后这块还留在页面上').toBeNull();
    act(() => mountSiteFieldComparison());
    await flush();
    expect(sentCount(), '切走再回来不该重发这一串读取').toBe(afterFirst);
    expect(block()?.dataset.state).toBe('ready');
    expect(block()?.textContent).toContain('各站记成什么');
  });

  it('单站读取失败只挡住这一站，其它站照常给出', async () => {
    send.mockImplementation(async (request: Sent) => {
      if (request.type === 'SOURCE_MOVIE:QUERY') return queryPage(['javbus', 'missav']);
      if (request.key === 'key-javbus') return { success: false, error: '来源资料读取失败，请重新搜索或重试' };
      return projection('missav');
    });
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    const javbus = document.querySelector('[data-site="javbus"]')?.textContent ?? '';
    const missav = document.querySelector('[data-site="missav"]')?.textContent ?? '';
    expect(javbus).toContain('这一站的资料没读到：来源资料读取失败，请重新搜索或重试');
    expect(javbus).toContain('其它站的记录不受影响');
    expect(missav).toContain('missav 记的标题');
    expect(block()?.dataset.state).toBe('ready');
  });

  it('整串读失败时留下后台原话，点重新读一次会真的重发', async () => {
    send.mockImplementation(async (request: Sent) => (request.type === 'SOURCE_MOVIE:QUERY'
      ? { success: false, error: '来源资料读取失败，请重新搜索或重试' } as SourceMovieReadResponse
      : projection('javbus')));
    act(mountSiteFieldComparison);
    await flush();
    typeCode('ABC-001');
    click('查询');
    await flush();
    expect(block()?.dataset.state).toBe('failed');
    expect(block()?.textContent).toContain('各站记录没能读出来：来源资料读取失败，请重新搜索或重试');
    expect(block()?.textContent).toContain('查的是 ABC-001');
    // 失败也算读过：再点查询撞缓存，不再撞同一堵墙。
    click('查询');
    await flush();
    expect(sentCount()).toBe(1);
    // 「重新读一次」清掉缓存后重发，并且这时后台已能回话。
    send.mockImplementation(async (request: Sent) => (request.type === 'SOURCE_MOVIE:QUERY' ? queryPage(['javbus']) : projection('javbus')));
    click('重新读一次');
    await flush();
    expect(sentCount()).toBe(3);
    expect(block()?.dataset.state).toBe('ready');
    expect(block()?.textContent).toContain('只有 JavBus 记过这个番号');
  });
});
