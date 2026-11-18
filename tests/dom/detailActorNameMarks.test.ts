/**
 * @file detailActorNameMarks.test.ts
 * @description WP-C2 范围3（矩阵 #13）：JavBus/MissAV 详情页「演员名称增强」链接标记。
 *   纯消费两站详情适配器已解析的 movie.actors 字段（缺字段提需求单，不改禁碰文件）；
 *   口径与 JavDB 遗留 markActorsOnPage / 穿透行一致：黑名单红+删除线、收藏绿、订阅 🔔（可叠加走 title 合并）。
 *   库内身份键=站点前缀（`javbus:<starId>` / `missav:actresses/<slug>`），存量 JavDB 数字 id 键空间不重叠
 *   → 无记录时零可见变化；归一口径待拍板。夹具合成/低置信（真机 CF 403 待转正）。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { javbusDetail, javbusOrigin } from '../fixtures/javbus';
import { missavDetail } from '../fixtures/missav';
import { createSiteRegistry } from '../../apps/extension/src/features/siteSupport/application/siteRegistry';
import { javbusAdapter } from '../../apps/extension/src/features/siteSupport/adapters/javbus';
import { missavAdapter } from '../../apps/extension/src/features/siteSupport/adapters/missav';
import { createDetailActorLinkMarks } from '../../apps/extension/src/features/actorEnhancement/detailActorLinkMarks';
import { ENHANCEMENT_INSTALLERS } from '../../apps/extension/src/apps/content/installers';
import type { SitePage } from '../../apps/extension/src/features/siteSupport/domain/types';

const javbusUrl = `${javbusOrigin}/SSIS-001`;
const javbusAnchorHref = `${javbusOrigin}/star/2mV8DnmRj`;
const missavOrigin = 'https://missav.ws';
const missavUrl = `${missavOrigin}/dm75/cn/abc-001-uncensored-leak`;

function parseDetail(url: string, site: 'javbus' | 'missav'): SitePage {
    const registry = createSiteRegistry(site === 'javbus'
        ? [{ adapter: javbusAdapter, origins: [javbusOrigin] }]
        : [{ adapter: missavAdapter, origins: [missavOrigin] }]);
    return registry.parse({ url, document, pageInstanceId: `anm-${site}-test` });
}

async function flush(): Promise<void> {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

function actorAnchor(href: string): HTMLAnchorElement | null {
    return Array.from(document.querySelectorAll('a[href]')).find(a => a.href === href) ?? null;
}

interface DepsOptions {
    enabled?: boolean;
    record?: { id: string; name: string; favorited?: boolean; blacklisted?: boolean } | null;
    subscribedIds?: string[];
}

function harness(site: 'javbus' | 'missav', options: DepsOptions = {}) {
    const getActorById = vi.fn(async () => options.record ?? null);
    const getSubscribedActorIds = vi.fn(async () => new Set(options.subscribedIds ?? []));
    const controller = createDetailActorLinkMarks({
        siteId: site,
        isEnabled: () => options.enabled ?? true,
        getActorById,
        getSubscribedActorIds,
    });
    return { controller, getActorById, getSubscribedActorIds };
}

beforeEach(() => {
    document.body.innerHTML = '';
});

describe('detailActorLinkMarks · JavBus 详情演员链接标记', () => {
    it('库内黑名单记录 → 链接红色+删除线+title 黑名单', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parseDetail(javbusUrl, 'javbus');
        expect(page.snapshot.kind).toBe('detail');
        const { controller } = harness('javbus', { record: { id: 'javbus:2mV8DnmRj', name: 'Actor A', blacklisted: true } });
        await controller.update(page);
        await flush();
        const link = actorAnchor(javbusAnchorHref)!;
        expect(link.style.color).toBe('rgb(211, 47, 47)');
        expect(link.style.textDecoration).toBe('line-through');
        expect(link.title).toBe('黑名单');
    });

    it('库内收藏记录（favorited 缺省=已收藏）→ 绿色', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parseDetail(javbusUrl, 'javbus');
        const { controller } = harness('javbus', { record: { id: 'javbus:2mV8DnmRj', name: 'Actor A' } });
        await controller.update(page);
        await flush();
        const link = actorAnchor(javbusAnchorHref)!;
        expect(link.style.color).toBe('rgb(46, 125, 50)');
        expect(link.title).toBe('已收藏');
    });

    it('仅订阅 → 追加 🔔 徽章且不依赖穿透行 flush（详情锚点场景）', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parseDetail(javbusUrl, 'javbus');
        const { controller } = harness('javbus', { subscribedIds: ['javbus:2mV8DnmRj'] });
        await controller.update(page);
        await flush();
        const link = actorAnchor(javbusAnchorHref)!;
        const badge = link.nextElementSibling;
        expect(badge?.classList.contains('x-ap-actor-sub')).toBe(true);
        expect(badge?.textContent).toBe('🔔');
        expect(badge?.getAttribute('title')).toBe('已订阅');
    });

    it('无库内记录且未订阅 → 零可见变化（存量不变）', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parseDetail(javbusUrl, 'javbus');
        const { controller, getActorById } = harness('javbus', { record: null });
        await controller.update(page);
        await flush();
        const link = actorAnchor(javbusAnchorHref)!;
        expect(link.style.color).toBe('');
        expect(link.title).not.toBe('已收藏');
        expect(link.nextElementSibling?.classList.contains('x-ap-actor-sub') ?? false).toBe(false);
        expect(getActorById).toHaveBeenCalledWith('javbus:2mV8DnmRj');
    });

    it('门控关闭 → 不查询不标记', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parseDetail(javbusUrl, 'javbus');
        const { controller, getActorById } = harness('javbus', { enabled: false, record: { id: 'javbus:2mV8DnmRj', name: 'Actor A', blacklisted: true } });
        await controller.update(page);
        await flush();
        expect(getActorById).not.toHaveBeenCalled();
        expect(actorAnchor(javbusAnchorHref)!.title).not.toBe('黑名单');
    });

    it('重复 update 幂等：不叠加徽章', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parseDetail(javbusUrl, 'javbus');
        const { controller } = harness('javbus', { subscribedIds: ['javbus:2mV8DnmRj'] });
        await controller.update(page);
        await flush();
        await controller.update(page);
        await flush();
        const link = actorAnchor(javbusAnchorHref)!;
        expect(document.querySelectorAll('.x-ap-actor-sub').length).toBe(1);
        expect(link.nextElementSibling?.classList.contains('x-ap-actor-sub')).toBe(true);
    });
});

describe('detailActorLinkMarks · MissAV 详情演员链接标记（消费既有 actors 字段）', () => {
    it('女演员链接按前缀键 missav:actresses/actor-a 标记', async () => {
        document.body.innerHTML = missavDetail();
        const page = parseDetail(missavUrl, 'missav');
        expect(page.snapshot.kind).toBe('detail');
        const { controller, getActorById } = harness('missav', { record: { id: 'missav:actresses/actor-a', name: 'Actor A' } });
        await controller.update(page);
        await flush();
        expect(getActorById).toHaveBeenCalledWith('missav:actresses/actor-a');
        const link = actorAnchor(`${missavOrigin}/dm31/cn/actresses/actor-a`)!;
        expect(link.style.color).toBe('rgb(46, 125, 50)');
    });

    it('非详情 kind → no-op', async () => {
        document.body.innerHTML = `<div>x</div>`;
        const { controller, getActorById } = harness('javbus');
        const page: SitePage = {
            snapshot: { kind: 'list', context: { siteId: 'javbus', origin: javbusOrigin, url: javbusUrl }, movies: [], coverage: 'partial' },
            bindings: { movies: [] },
        } as unknown as SitePage;
        await controller.update(page);
        await flush();
        expect(getActorById).not.toHaveBeenCalled();
    });
});

describe('detailActorNameMarks installer 注册面', () => {
    it('注册 id/站点/特性/详情主门', () => {
        const installer = ENHANCEMENT_INSTALLERS.find(i => i.id === 'detailActorNameMarks');
        expect(installer).toBeDefined();
        expect(installer!.assembleOn).toEqual(expect.arrayContaining(['javbus', 'missav']));
        expect(installer!.gatedByDetailMaster).toBe(true);
        const feature = installer!.features.find(f => f.feature === '演员名称增强');
        expect(feature!.sites).toEqual(expect.arrayContaining(['javbus', 'missav']));
    });
});
