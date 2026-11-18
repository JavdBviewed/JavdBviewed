/**
 * @file siteCardActorPenetrationJavbus.test.ts
 * @description WP-C2 范围1：演员穿透 JavBus 半边（矩阵 #6）。
 *   复用 MissAV 半边的 siteCardActors 链路（同门控、同 7 天缓存、同抑制机制），
 *   锁定：站点前缀缓存键防串（`javbus:<code>` vs `missav:<code>`）、女演员身份口径
 *   （JavBus externalId 为裸 star id、无男优命名空间故全量保留）、演员页 kind=actor 同链路穿透、
 *   行位低置信回落（JavBus 卡无日期 class → 卡片末尾追加）与 installer 注册面/META 一致性。
 *   夹具为合成结构（tests/fixtures/javbus.ts，真机 CF 403 待转正），只锁接线不锁真机 DOM。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { javbusActorPage, javbusCard, javbusDetail, javbusOrigin } from '../fixtures/javbus';
import { missavCard, missavDetail } from '../fixtures/missav';
import { createSiteRegistry } from '../../apps/extension/src/features/siteSupport/application/siteRegistry';
import { javbusAdapter } from '../../apps/extension/src/features/siteSupport/adapters/javbus';
import { missavAdapter } from '../../apps/extension/src/features/siteSupport/adapters/missav';
import { createSiteCardActorPenetration } from '../../apps/extension/src/features/listEnhancement/actorPenetration/siteCardActorPenetration';
import { createDefaultListEnhancementConfig, isSiteCardActorPenetrationEnabled } from '../../apps/extension/src/features/listEnhancement/domain/config';
import { ENHANCEMENT_INSTALLERS } from '../../apps/extension/src/apps/content/installers';
import type { SitePage } from '../../apps/extension/src/features/siteSupport/domain/types';

const code = 'SSIS-001';
const listUrl = `${javbusOrigin}/`;
const movieUrl = `${javbusOrigin}/${code}`;
const starUrl = `${javbusOrigin}/star/2mV8DnmRj`;

function javbusRegistry() {
    return createSiteRegistry([{ adapter: javbusAdapter, origins: [javbusOrigin] }]);
}

function parseJavbusPage(url: string): SitePage {
    return javbusRegistry().parse({ url, document, pageInstanceId: 'javbus-c2-test' });
}

async function flush(): Promise<void> {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

interface Harness {
    update: (page: SitePage) => void;
    reset: () => void;
    dispose: () => void;
    fetchDetail: ReturnType<typeof vi.fn>;
    readCache: ReturnType<typeof vi.fn>;
    writeSuccess: ReturnType<typeof vi.fn>;
    writeFailure: ReturnType<typeof vi.fn>;
}

function harness(options: {
    enabled?: boolean;
    cache?: 'miss' | 'hit' | 'failed';
    detailHtml?: string;
    status?: number;
}): Harness {
    const fetchDetail = vi.fn(async () => ({
        html: options.detailHtml ?? javbusDetail(code),
        finalUrl: movieUrl,
        status: options.status ?? 200,
    }));
    const readCache = vi.fn(async () => options.cache === 'hit'
        ? { status: 'hit' as const, value: { actors: [{ id: 'cachedstar', name: 'Cached Star', href: `${javbusOrigin}/star/cachedstar`, gender: 'female' as const }], hasMore: false, fetchedAt: Date.now() } }
        : options.cache === 'failed'
            ? { status: 'failed' as const }
            : { status: 'miss' as const });
    const writeSuccess = vi.fn(async () => undefined);
    const writeFailure = vi.fn(async () => undefined);
    const controller = createSiteCardActorPenetration({
        siteId: 'javbus',
        pageInstanceId: 'javbus-c2-test',
        isEnabled: () => options.enabled ?? false,
        getRegistry: javbusRegistry,
        fetchDetail,
        readCache,
        writeSuccess,
        writeFailure,
        logger: () => undefined,
    });
    return Object.assign(controller, { fetchDetail, readCache, writeSuccess, writeFailure });
}

function rowLinks(cardRoot: Element): HTMLAnchorElement[] {
    return [...cardRoot.querySelectorAll<HTMLAnchorElement>('a.x-ap-actor')];
}

beforeEach(() => { document.head.innerHTML = ''; document.body.innerHTML = `<div id="waterfall">${javbusCard(code)}</div>`; });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('门控：JavBus 站点位（与 MissAV 半边同语义，新键不写 DEFAULT=存量零变化）', () => {
    it('默认关：站点位缺省不放行；显式 true 且两级开关齐备才放行', () => {
        const base = createDefaultListEnhancementConfig();
        expect(base.actorPenetrationSources).toBeUndefined();
        expect(isSiteCardActorPenetrationEnabled({ ...base, enabled: true, enableActorPenetration: true }, 'javbus')).toBe(false);
        const on = { ...base, enabled: true, enableActorPenetration: true, actorPenetrationSources: { javbus: true } };
        expect(isSiteCardActorPenetrationEnabled(on, 'javbus')).toBe(true);
        expect(isSiteCardActorPenetrationEnabled(on, 'missav')).toBe(false);
        expect(isSiteCardActorPenetrationEnabled(on, 'javdb')).toBe(false);
    });
});

describe('siteCardActors 控制器 JavBus 半边：抓取/解析/缓存', () => {
    it('门控关：完全不读缓存、不发详情请求', async () => {
        const h = harness({ enabled: false });
        h.update(parseJavbusPage(listUrl));
        await flush();
        expect(h.readCache).not.toHaveBeenCalled();
        expect(h.fetchDetail).not.toHaveBeenCalled();
    });

    it('门控开：详情交 javbus 适配器解析，女演员行落卡（externalId=裸 star id）', async () => {
        const h = harness({ enabled: true });
        h.update(parseJavbusPage(listUrl));
        await flush();
        expect(h.fetchDetail).toHaveBeenCalledTimes(1);
        expect(h.fetchDetail.mock.calls[0]![0]).toBe(movieUrl);
        const links = rowLinks(document.querySelector('#waterfall .item')!);
        expect(links.map(a => a.textContent)).toEqual(['Actor A']);
        expect(links[0]!.getAttribute('href')).toBe(`${javbusOrigin}/star/2mV8DnmRj`);
        expect(h.writeSuccess).toHaveBeenCalledTimes(1);
        const [key, value] = h.writeSuccess.mock.calls[0]!;
        // 缓存键带站点前缀：与 MissAV 同键空间但绝不串（裸号键已被 WP-C 前缀规则统一）
        expect(key).toBe('javbus:ssis-001');
        expect(value.actors).toEqual([{ id: '2mV8DnmRj', name: 'Actor A', href: `${javbusOrigin}/star/2mV8DnmRj`, gender: 'female' }]);
    });

    it('缓存命中按 javbus 前缀键读取，不再发请求', async () => {
        const h = harness({ enabled: true, cache: 'hit' });
        h.update(parseJavbusPage(listUrl));
        await flush();
        expect(h.readCache).toHaveBeenCalledWith('javbus:ssis-001');
        expect(h.fetchDetail).not.toHaveBeenCalled();
        expect(rowLinks(document.querySelector('#waterfall .item')!).map(a => a.textContent)).toEqual(['Cached Star']);
    });

    it('跨站同番号不串：missav 键与 javbus 键各自独立读写', async () => {
        const missavRegistry = createSiteRegistry([{ adapter: missavAdapter, origins: ['https://missav.ws'] }]);
        const missavReadCache = vi.fn(async () => ({ status: 'miss' as const }));
        const missavFetchDetail = vi.fn(async () => ({ html: missavDetail(), finalUrl: 'https://missav.ws/cn/abc-001-uncensored-leak', status: 200 }));
        const missavController = createSiteCardActorPenetration({
            siteId: 'missav',
            pageInstanceId: 'missav-c2-test',
            isEnabled: () => true,
            getRegistry: () => missavRegistry,
            fetchDetail: missavFetchDetail,
            readCache: missavReadCache,
            writeSuccess: vi.fn(async () => undefined),
            writeFailure: vi.fn(async () => undefined),
            logger: () => undefined,
        });
        document.body.innerHTML = `<main><div class="grid grid-cols-2">${missavCard('abc-001-uncensored-leak')}</div></main>`;
        missavController.update(missavRegistry.parse({ url: 'https://missav.ws/cn', document, pageInstanceId: 'missav-c2-test' }));
        await flush();
        const javbusH = harness({ enabled: true });
        document.body.innerHTML = `<div id="waterfall">${javbusCard('abc-001-uncensored-leak', 'ABC-001 UNCENSORED LEAK')}</div>`;
        javbusH.update(parseJavbusPage(listUrl));
        await flush();
        // 两站各自成键：missav 侧不读 javbus 键，javbus 侧读自己的前缀键
        expect(missavReadCache.mock.calls.map(c => c[0])).toEqual(['missav:abc-001-uncensored-leak']);
        expect(javbusH.readCache.mock.calls.map(c => c[0])).toEqual(['javbus:abc-001-uncensored-leak']);
    });

    it('演员页（/star/<id>）kind=actor 同链路穿透', async () => {
        document.body.innerHTML = javbusActorPage();
        const page = parseJavbusPage(starUrl);
        expect(page.snapshot.kind).toBe('actor');
        const h = harness({ enabled: true });
        h.update(page);
        await flush();
        expect(h.fetchDetail).toHaveBeenCalledTimes(1);
        expect(rowLinks(document.querySelector('#waterfall .item')!).map(a => a.textContent)).toEqual(['Actor A']);
    });

    it('CF 壳/非详情解析不成：写 javbus 前缀失败键，卡片保持原状', async () => {
        const h = harness({ enabled: true, detailHtml: '<html><body><h1>Just a moment...</h1></body></html>' });
        h.update(parseJavbusPage(listUrl));
        await flush();
        expect(h.writeFailure).toHaveBeenCalledWith('javbus:ssis-001');
        expect(rowLinks(document.querySelector('#waterfall .item')!)).toHaveLength(0);
    });

    it('行位低置信回落：JavBus 卡无日期 class，行容器落卡片末尾（合成夹具口径）', async () => {
        const h = harness({ enabled: true });
        h.update(parseJavbusPage(listUrl));
        await flush();
        const item = document.querySelector('#waterfall .item')!;
        expect(item.lastElementChild?.classList.contains('x-ap-actor-row-container')).toBe(true);
    });
});

describe('installer 注册面与 META 一致性（#6 JavBus 半边）', () => {
    it('siteCardActors 已扩至 JavBus：assembleOn 与 features.sites 同步含 javbus', () => {
        const installer = ENHANCEMENT_INSTALLERS.find(item => item.id === 'siteCardActors');
        expect(installer).toBeDefined();
        expect(installer!.assembleOn).toEqual(['missav', 'javbus']);
        expect(installer!.features).toEqual([expect.objectContaining({ feature: '演员穿透', sites: ['missav', 'javbus'] })]);
    });
});
