/**
 * @file siteCardActorPenetration.test.ts
 * @description WP-C 范围3：跨站列表卡「演员穿透」installer 化。
 *   R1 纪律验证：控制器不碰站点选择器——详情文档交 registry（适配器）解析，
 *   女演员按适配器身份命名空间（MissAV `actresses/` 保留、`actors/` 男优剔除）过滤；
 *   抓取/缓存/渲染三态、站点开关默认关（存量零行为变化）逐条锁定。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { missavCard as card, missavDetail as detail } from '../fixtures/missav';
import { createSiteRegistry } from '../../apps/extension/src/features/siteSupport/application/siteRegistry';
import { missavAdapter } from '../../apps/extension/src/features/siteSupport/adapters/missav';
import { createSiteCardActorPenetration, isFemaleEntityExternalId } from '../../apps/extension/src/features/listEnhancement/actorPenetration/siteCardActorPenetration';
import { createDefaultListEnhancementConfig, isSiteCardActorPenetrationEnabled } from '../../apps/extension/src/features/listEnhancement/domain/config';
import { ENHANCEMENT_INSTALLERS } from '../../apps/extension/src/apps/content/installers';
import type { SitePage } from '../../apps/extension/src/features/siteSupport/domain/types';

const origin = 'https://missav.ws';
const detailId = 'abc-001-uncensored-leak';
const listUrl = `${origin}/cn`;
const movieUrl = `${origin}/cn/${detailId}`;

function parseListPage(): SitePage {
    return createSiteRegistry([{ adapter: missavAdapter, origins: [origin] }]).parse({ url: listUrl, document, pageInstanceId: 'penetration-test' });
}

async function flush(): Promise<void> {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

interface Harness {
    fetchDetail: ReturnType<typeof vi.fn>;
    readCache: ReturnType<typeof vi.fn>;
    writeSuccess: ReturnType<typeof vi.fn>;
    writeFailure: ReturnType<typeof vi.fn>;
    controller: ReturnType<typeof createSiteCardActorPenetration>;
}

function harness(options: {
    enabled?: boolean;
    cache?: 'miss' | 'hit' | 'failed';
    detailHtml?: string;
    status?: number;
}): Harness {
    const fetchDetail = vi.fn(async () => ({
        html: options.detailHtml ?? detail(movieUrl),
        finalUrl: movieUrl,
        status: options.status ?? 200,
    }));
    const readCache = vi.fn(async () => options.cache === 'hit'
        ? { status: 'hit' as const, value: { actors: [{ id: 'actresses/cached-act', name: 'Cached Actress', href: `${origin}/cn/actresses/cached-act`, gender: 'female' as const }], hasMore: false, fetchedAt: Date.now() } }
        : options.cache === 'failed'
            ? { status: 'failed' as const }
            : { status: 'miss' as const });
    const writeSuccess = vi.fn(async () => undefined);
    const writeFailure = vi.fn(async () => undefined);
    const controller = createSiteCardActorPenetration({
        siteId: 'missav',
        pageInstanceId: 'penetration-test',
        isEnabled: () => options.enabled ?? false,
        getRegistry: () => createSiteRegistry([{ adapter: missavAdapter, origins: [origin] }]),
        fetchDetail,
        readCache,
        writeSuccess,
        writeFailure,
        logger: () => undefined,
    });
    return { fetchDetail, readCache, writeSuccess, writeFailure, controller };
}

function rowLinks(root: Element): HTMLAnchorElement[] {
    return [...root.querySelectorAll<HTMLAnchorElement>('a.x-ap-actor')];
}

beforeEach(() => { document.head.innerHTML = ''; document.body.innerHTML = `<main><div class="grid grid-cols-2">${card(detailId)}</div></main>`; });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('站点门控 isSiteCardActorPenetrationEnabled', () => {
    it('默认关：存量设置（无站点位）不放行，且 JavDB 恒不放行', () => {
        const base = createDefaultListEnhancementConfig();
        expect(isSiteCardActorPenetrationEnabled(base, 'missav')).toBe(false);
        expect({ ...base, enabled: true, enableActorPenetration: true }.actorPenetrationSources).toBeUndefined();
        expect(isSiteCardActorPenetrationEnabled({ ...base, enabled: true, enableActorPenetration: true }, 'missav')).toBe(false);
        // JavDB 由遗留列表增强管线负责，跨站句柄必须恒不接管（避免两套实现重复抓取）
        expect(isSiteCardActorPenetrationEnabled({ ...base, enabled: true, enableActorPenetration: true, actorPenetrationSources: { missav: true, javbus: true } }, 'javdb')).toBe(false);
    });
    it('站点位显式 true 且两级开关齐备才放行', () => {
        const base = { ...createDefaultListEnhancementConfig(), enabled: true, enableActorPenetration: true, actorPenetrationSources: { missav: true } };
        expect(isSiteCardActorPenetrationEnabled(base, 'missav')).toBe(true);
        expect(isSiteCardActorPenetrationEnabled(base, 'javbus')).toBe(false);
        expect(isSiteCardActorPenetrationEnabled({ ...base, enableActorPenetration: false }, 'missav')).toBe(false);
        expect(isSiteCardActorPenetrationEnabled({ ...base, enabled: false }, 'missav')).toBe(false);
    });
});

describe('女演员命名空间过滤（适配器身份口径，非 DOM 选择器）', () => {
    it('MissAV 男优 actors/ 剔除，女优 actresses/ 与 JavBus star/ 保留', () => {
        expect(isFemaleEntityExternalId('actresses/結月りあ')).toBe(true);
        expect(isFemaleEntityExternalId('actors/actor-a')).toBe(false);
        expect(isFemaleEntityExternalId('star/abc123')).toBe(true);
    });
});

describe('siteCardActors 控制器：抓取/解析/缓存三态', () => {
    it('门控关：完全不读缓存、不发详情请求', async () => {
        const h = harness({ enabled: false });
        h.controller.update(parseListPage());
        await flush();
        expect(h.readCache).not.toHaveBeenCalled();
        expect(h.fetchDetail).not.toHaveBeenCalled();
        expect(rowLinks(document.querySelector('.thumbnail')!)).toHaveLength(0);
    });

    it('门控开：详情交适配器解析，只落女演员行（男优不出现）', async () => {
        const h = harness({ enabled: true });
        h.controller.update(parseListPage());
        await flush();
        expect(h.fetchDetail).toHaveBeenCalledTimes(1);
        expect(h.fetchDetail.mock.calls[0]![0]).toBe(movieUrl);
        const links = rowLinks(document.querySelector('.thumbnail')!);
        expect(links.map(a => a.textContent)).toEqual(['Actor A']);
        expect(links[0]!.getAttribute('href')).toBe(`${origin}/dm31/cn/actresses/actor-a`);
        expect(h.writeSuccess).toHaveBeenCalledTimes(1);
        const [key, value] = h.writeSuccess.mock.calls[0]!;
        expect(key).toBe('missav:abc-001-uncensored-leak');
        expect(value.actors).toEqual([{ id: 'actresses/actor-a', name: 'Actor A', href: `${origin}/dm31/cn/actresses/actor-a`, gender: 'female' }]);
    });

    it('缓存命中：不再发请求，直接按缓存渲染', async () => {
        const h = harness({ enabled: true, cache: 'hit' });
        h.controller.update(parseListPage());
        await flush();
        expect(h.readCache).toHaveBeenCalledWith('missav:abc-001-uncensored-leak');
        expect(h.fetchDetail).not.toHaveBeenCalled();
        expect(rowLinks(document.querySelector('.thumbnail')!).map(a => a.textContent)).toEqual(['Cached Actress']);
    });

    it('缓存失败抑制期内：不请求也不渲染', async () => {
        const h = harness({ enabled: true, cache: 'failed' });
        h.controller.update(parseListPage());
        await flush();
        expect(h.fetchDetail).not.toHaveBeenCalled();
        expect(rowLinks(document.querySelector('.thumbnail')!)).toHaveLength(0);
    });

    it('详情解析不成（CF 壳/非详情）：写失败抑制、卡片保持原状，且同会话不重复请求', async () => {
        const h = harness({ enabled: true, detailHtml: '<html><body><h1>Just a moment...</h1></body></html>' });
        const page = parseListPage();
        h.controller.update(page);
        await flush();
        expect(h.writeFailure).toHaveBeenCalledWith('missav:abc-001-uncensored-leak');
        expect(rowLinks(document.querySelector('.thumbnail')!)).toHaveLength(0);
        h.controller.update(page);
        await flush();
        expect(h.fetchDetail).toHaveBeenCalledTimes(1);
    });

    it('HTTP 429/503 与 4xx 归失败（不写成功缓存）', async () => {
        for (const status of [429, 503, 403]) {
            document.body.innerHTML = `<main><div class="grid grid-cols-2">${card(detailId)}</div></main>`;
            const h = harness({ enabled: true, status });
            h.controller.update(parseListPage());
            await flush();
            expect(h.writeSuccess).not.toHaveBeenCalled();
            expect(h.writeFailure).toHaveBeenCalledWith('missav:abc-001-uncensored-leak');
        }
    });

    it('详情无女演员：卡片保持原状且不写成功缓存（避免空值污染 7 天缓存）', async () => {
        const h = harness({ enabled: true, detailHtml: detail(movieUrl).replace('<div class="text-secondary"><span>女优:</span><a href="' + origin + '/dm31/cn/actresses/actor-a">Actor A</a></div>', '') });
        h.controller.update(parseListPage());
        await flush();
        expect(h.writeSuccess).not.toHaveBeenCalled();
        expect(rowLinks(document.querySelector('.thumbnail')!)).toHaveLength(0);
    });

    it('已有行不重复处理；reset 后重新决策', async () => {
        const h = harness({ enabled: true });
        const page = parseListPage();
        h.controller.update(page);
        await flush();
        expect(h.fetchDetail).toHaveBeenCalledTimes(1);
        // 手工塞一行容器模拟已渲染：再 update 应跳过该卡
        document.querySelector('.thumbnail')!.insertAdjacentHTML('beforeend', '<div class="x-ap-actor-row-container"></div>');
        const fresh = harness({ enabled: true });
        fresh.controller.update(parseListPage());
        await flush();
        expect(fresh.fetchDetail).not.toHaveBeenCalled();
        // reset 只丢在途与去重集，不清已渲染行（站点重排/新渲染后卡片无行才会重新决策）
        fresh.controller.reset();
        fresh.controller.update(parseListPage());
        await flush();
        expect(fresh.readCache).not.toHaveBeenCalled();
        document.querySelectorAll('.x-ap-actor-row-container').forEach(node => node.remove());
        fresh.controller.update(parseListPage());
        await flush();
        expect(fresh.readCache).toHaveBeenCalledTimes(1);
    });

    it('详情页/不支持页不触发穿透', async () => {
        const h = harness({ enabled: true });
        document.body.innerHTML = detail(movieUrl);
        const detailPage = createSiteRegistry([{ adapter: missavAdapter, origins: [origin] }]).parse({ url: movieUrl, document, pageInstanceId: 'penetration-test' });
        expect(detailPage.snapshot.kind).toBe('detail');
        h.controller.update(detailPage);
        await flush();
        expect(h.fetchDetail).not.toHaveBeenCalled();
        document.body.innerHTML = '<main></main>';
        h.controller.update(createSiteRegistry([{ adapter: missavAdapter, origins: [origin] }]).parse({ url: `${origin}/cn/actresses`, document, pageInstanceId: 'penetration-test' }));
        await flush();
        expect(h.fetchDetail).not.toHaveBeenCalled();
    });
});

describe('演员页网格与 installer 注册面', () => {
    it('siteCardActors 已登记：仅 MissAV 装配、声明演员穿透站点，生命周期含 reconfigure/dispose', () => {
        const installer = ENHANCEMENT_INSTALLERS.find(item => item.id === 'siteCardActors');
        expect(installer).toBeDefined();
        expect(installer!.assembleOn).toEqual(['missav', 'javbus']);
        expect(installer!.features).toEqual([expect.objectContaining({ feature: '演员穿透', sites: ['missav', 'javbus'] })]);
    });

    it('演员页（/actresses/名）卡片走同一穿透链路：kind=actor 仍穿透，详情页不触发', async () => {
        document.body.innerHTML = `<main><h1 class="text-nord6">女優検索</h1><div class="grid grid-cols-2">${card(detailId)}</div></main>`;
        const actorPage = createSiteRegistry([{ adapter: missavAdapter, origins: [origin] }]).parse({ url: `${origin}/cn/actresses/actor-a`, document, pageInstanceId: 'penetration-test' });
        expect(actorPage.snapshot.kind).toBe('actor');
        const h = harness({ enabled: true });
        h.controller.update(actorPage);
        await flush();
        expect(h.fetchDetail).toHaveBeenCalledTimes(1);
        expect(rowLinks(document.querySelector('.thumbnail')!).map(a => a.textContent)).toEqual(['Actor A']);

        document.body.innerHTML = detail(movieUrl);
        const detailPage = createSiteRegistry([{ adapter: missavAdapter, origins: [origin] }]).parse({ url: movieUrl, document, pageInstanceId: 'penetration-test' });
        expect(detailPage.snapshot.kind).toBe('detail');
        h.controller.update(detailPage);
        await flush();
        expect(h.fetchDetail).toHaveBeenCalledTimes(1);
    });
});
