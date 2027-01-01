/**
 * @file actorFavoriteSync.test.ts
 * @description 演员收藏「进页同步源站」单测：四态 + 幂等 + 触发对象断言。
 *   四态：扩展藏∧源站不藏→触发；双藏→不触发；扩展不藏∧源站藏→不触发；门控关→不触发。
 *   幂等：同文档二次调用不触发（already-synced）。
 *   触发对象：JavBus 原生控件在位→click 站点控件；JavBus 控件缺位但令牌在位→POST addfavorite.php；
 *   JavDB→POST /actors/<id>/collect（fetch 桩断言）。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    syncActorFavoriteOnPage,
    type ActorFavoriteSyncDeps,
    type ActorFavoriteSyncSiteId,
} from '../../apps/extension/src/features/actors/favoriteSync';

const JAVBUS_ORIGIN = 'https://www.javbus.com';
const JAVDB_ORIGIN = 'https://javdb.com';

interface JavbusDocOptions {
    /** 原生收藏控件（.info .mypointer[value]）是否在位。 */
    withNative?: boolean;
    /** 控件在位时的收藏态文案（已收藏/未收藏）。 */
    collected?: boolean;
    /** 令牌输入框（input#token）是否在位。 */
    withToken?: boolean;
}

/** JavBus 演员页夹具：控件与令牌按选项拼装（选择器契约见 favoriteSync 头注）。 */
function javbusActorDoc(options: JavbusDocOptions = {}): Document {
    const { withNative = false, collected = false, withToken = true } = options;
    const native = withNative
        ? `<div class="info"><a class="mypointer" value="okq" title="${collected ? '已收藏' : '收藏'}">${collected ? '★ 已收藏' : '☆ 收藏'}</a></div>`
        : '';
    const token = withToken ? '<input id="token" type="hidden" value="TK1">' : '';
    document.body.innerHTML = `<div class="container"><div class="avatar-box"><div class="photo-info"><span>三上悠亜</span></div></div>${native}${token}</div>`;
    return document;
}

/** JavDB 演员页夹具：双锚点可见性表达源站收藏态（uncollect 可见=已收藏）。 */
function javdbActorDoc(collected: boolean): Document {
    document.body.innerHTML = collected
        ? '<a id="button-collect-actor" href="/actors/abc/collect" hidden>收藏</a><a id="button-uncollect-actor" href="/actors/abc/uncollect">取消收藏</a>'
        : '<a id="button-collect-actor" href="/actors/abc/collect">收藏</a><a id="button-uncollect-actor" href="/actors/abc/uncollect" hidden>取消收藏</a>';
    return document;
}

/** 请求桩：2xx + 文本/JSON 响应（collect 与 addfavorite 共用形态）。 */
function mockFetch(): ReturnType<typeof vi.fn> {
    return vi.fn(async (): Promise<Response> => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => '{"act":"ok","token":"TK2"}',
    }) as unknown as Response);
}

function makeDeps(overrides: Partial<ActorFavoriteSyncDeps> & { siteId: ActorFavoriteSyncSiteId }): ActorFavoriteSyncDeps {
    return {
        isEnabled: () => true,
        getFavoriteMark: async () => true,
        ...overrides,
    };
}

beforeEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('data-x-actor-favorite-sync');
});

describe('演员收藏进页同步：四态', () => {
    it('扩展藏 ∧ 源站不藏（JavBus 控件在位未收藏）→ 点击站点原生控件', async () => {
        const doc = javbusActorDoc({ withNative: true, collected: false });
        const onClick = vi.fn();
        doc.querySelector<HTMLElement>('.mypointer[value]')?.addEventListener('click', onClick);
        const outcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javbus',
            href: `${JAVBUS_ORIGIN}/star/okq`,
            doc,
        }));
        expect(outcome).toEqual({ triggered: true, via: 'native-click' });
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('扩展藏 ∧ 源站不藏（JavDB 双锚点未收藏）→ 调收藏接口 /actors/<id>/collect', async () => {
        const fetchImpl = mockFetch();
        const outcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javdb',
            href: `${JAVDB_ORIGIN}/actors/abc`,
            doc: javdbActorDoc(false),
            fetchImpl,
            flipWatchMs: 0,
            sleepImpl: async () => undefined,
        }));
        expect(outcome).toEqual({ triggered: true, via: 'site-post' });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(String(fetchImpl.mock.calls[0]?.[0] ?? '')).toContain('/actors/abc/collect');
    });

    it('扩展藏 ∧ 源站不藏（JavBus 控件缺位但令牌在位）→ POST addfavorite.php', async () => {
        const fetchImpl = mockFetch();
        const outcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javbus',
            href: `${JAVBUS_ORIGIN}/star/okq`,
            doc: javbusActorDoc({ withNative: false, withToken: true }),
            fetchImpl,
        }));
        expect(outcome).toEqual({ triggered: true, via: 'site-post' });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const url = String(fetchImpl.mock.calls[0]?.[0] ?? '');
        expect(url).toContain('/ajax/addfavorite.php');
        expect(url).toContain('code=okq');
        expect(url).toContain('token=TK1');
    });

    it('双收藏 → 不触发（JavDB uncollect 可见 / JavBus 控件已收藏）', async () => {
        const fetchImpl = mockFetch();
        const javdbOutcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javdb',
            href: `${JAVDB_ORIGIN}/actors/abc`,
            doc: javdbActorDoc(true),
            fetchImpl,
        }));
        expect(javdbOutcome).toEqual({ triggered: false, reason: 'site-favorited' });
        // 同一文档两半各验一站：清掉第一半落下的页级幂等标记再验 JavBus
        document.documentElement.removeAttribute('data-x-actor-favorite-sync');
        const onClick = vi.fn();
        const javbusDoc = javbusActorDoc({ withNative: true, collected: true });
        javbusDoc.querySelector<HTMLElement>('.mypointer[value]')?.addEventListener('click', onClick);
        const javbusOutcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javbus',
            href: `${JAVBUS_ORIGIN}/star/okq`,
            doc: javbusDoc,
            fetchImpl,
        }));
        expect(javbusOutcome).toEqual({ triggered: false, reason: 'site-favorited' });
        expect(onClick).not.toHaveBeenCalled();
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('扩展不藏 ∧ 源站藏 → 不触发（单向补齐，反向不动）', async () => {
        const fetchImpl = mockFetch();
        const outcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javdb',
            href: `${JAVDB_ORIGIN}/actors/abc`,
            doc: javdbActorDoc(true),
            fetchImpl,
            getFavoriteMark: async () => false,
        }));
        expect(outcome).toEqual({ triggered: false, reason: 'ext-not-favorited' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('门控关 → 不触发', async () => {
        const fetchImpl = mockFetch();
        const outcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javdb',
            href: `${JAVDB_ORIGIN}/actors/abc`,
            doc: javdbActorDoc(false),
            fetchImpl,
            isEnabled: () => false,
        }));
        expect(outcome).toEqual({ triggered: false, reason: 'gate-off' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});

describe('演员收藏进页同步：边界', () => {
    it('幂等：同文档二次调用不重复触发', async () => {
        const doc = javbusActorDoc({ withNative: true, collected: false });
        const onClick = vi.fn();
        doc.querySelector<HTMLElement>('.mypointer[value]')?.addEventListener('click', onClick);
        const deps = makeDeps({ siteId: 'javbus', href: `${JAVBUS_ORIGIN}/star/okq`, doc });
        const first = await syncActorFavoriteOnPage(deps);
        const second = await syncActorFavoriteOnPage(deps);
        expect(first).toEqual({ triggered: true, via: 'native-click' });
        expect(second).toEqual({ triggered: false, reason: 'already-synced' });
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('非演员页 → 不触发且不落幂等标记', async () => {
        const fetchImpl = mockFetch();
        const outcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javbus',
            href: `${JAVBUS_ORIGIN}/OFKE-001`,
            doc: javbusActorDoc(),
            fetchImpl,
        }));
        expect(outcome).toEqual({ triggered: false, reason: 'not-actor-page' });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(document.documentElement.getAttribute('data-x-actor-favorite-sync')).toBeNull();
    });

    it('JavBus 控件与令牌皆缺位 → 无可写手段，不触发', async () => {
        const fetchImpl = mockFetch();
        const outcome = await syncActorFavoriteOnPage(makeDeps({
            siteId: 'javbus',
            href: `${JAVBUS_ORIGIN}/star/okq`,
            doc: javbusActorDoc({ withNative: false, withToken: false }),
            fetchImpl,
        }));
        expect(outcome).toEqual({ triggered: false, reason: 'trigger-none' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});