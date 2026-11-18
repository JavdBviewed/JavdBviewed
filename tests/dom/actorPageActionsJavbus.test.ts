/**
 * @file actorPageActionsJavbus.test.ts
 * @description WP-C2 范围2：演员操作按钮 JavBus 演员页（矩阵 #25）。
 *   actorEnhancementGate 站点化：JavDB 遗留判定逐字不变；JavBus/MissAV 走「全局门 ∪ 站点位（默认关）」新语义。
 *   按钮接 actorEnhancementManager 同款本地口径（收藏/拉黑=演员库、订阅=newWorksManager），
 *   库内身份键带站点前缀（javbus:<starId>），不接 JavDB 站点收藏端点（JavBus 无对应端点已证）。
 *   夹具为合成结构（tests/fixtures/javbus.ts），行位/按钮位仅锁适配器契约，真机 CF 403 待转正。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { javbusActorPage, javbusCard, javbusOrigin } from '../fixtures/javbus';
import { createSiteRegistry } from '../../apps/extension/src/features/siteSupport/application/siteRegistry';
import { javbusAdapter } from '../../apps/extension/src/features/siteSupport/adapters/javbus';
import { isActorEnhancementEnabled, isActorEnhancementEnabledForSite } from '../../apps/extension/src/features/actorEnhancement/actorEnhancementGate';
import { createActorPageActions } from '../../apps/extension/src/features/actorEnhancement/actorPageActions';
import { ENHANCEMENT_INSTALLERS } from '../../apps/extension/src/apps/content/installers';
import type { SitePage } from '../../apps/extension/src/features/siteSupport/domain/types';

const starId = '2mV8DnmRj';
const namespacedId = `javbus:${starId}`;
const actorUrl = `${javbusOrigin}/star/${starId}`;

function parseActorPage(): SitePage {
    document.body.innerHTML = javbusActorPage(starId);
    return createSiteRegistry([{ adapter: javbusAdapter, origins: [javbusOrigin] }])
        .parse({ url: actorUrl, document, pageInstanceId: 'apa-test' });
}

describe('actorEnhancementGate 站点化（#25 前置）', () => {
    it('JavDB 遗留判定逐字不变（双写字段优先级照旧）', () => {
        expect(isActorEnhancementEnabled({})).toBe(true);
        expect(isActorEnhancementEnabled({ userExperience: { enableActorEnhancement: false } })).toBe(false);
        expect(isActorEnhancementEnabledForSite({}, 'javdb')).toBe(true);
        expect(isActorEnhancementEnabledForSite({ actorEnhancement: { enabled: false } }, 'javdb')).toBe(false);
    });

    it('JavBus/MissAV：全局门开 + 站点位显式开才放行；站点位缺省=关（存量零变化）', () => {
        const globalOn = { userExperience: { enableActorEnhancement: true } };
        expect(isActorEnhancementEnabledForSite(globalOn, 'javbus')).toBe(false);
        expect(isActorEnhancementEnabledForSite({ ...globalOn, actorEnhancement: { sites: { javbus: true } } }, 'javbus')).toBe(true);
        expect(isActorEnhancementEnabledForSite({ ...globalOn, actorEnhancement: { sites: { javbus: true } } }, 'missav')).toBe(false);
        const globalOff = { userExperience: { enableActorEnhancement: false }, actorEnhancement: { sites: { javbus: true } } };
        expect(isActorEnhancementEnabledForSite(globalOff as never, 'javbus')).toBe(false);
    });

    it('旧字段兜底：无 ux 字段时全局门回退 actorEnhancement.enabled !== false', () => {
        expect(isActorEnhancementEnabledForSite({ actorEnhancement: { sites: { javbus: true } } }, 'javbus')).toBe(true);
    });
});

interface FakeLibrary {
    records: Map<string, { id: string; name: string; favorited?: boolean; blacklisted?: boolean }>;
    saveActor: ReturnType<typeof vi.fn>;
    setFavorited: ReturnType<typeof vi.fn>;
    setBlacklisted: ReturnType<typeof vi.fn>;
    port: { getActorById: (id: string) => Promise<unknown>; saveActor: (r: never) => Promise<void>; setFavorited: (id: string, v: boolean) => Promise<void>; setBlacklisted: (id: string, v: boolean) => Promise<void> };
}

function fakeLibrary(initial?: Array<{ id: string; name: string; favorited?: boolean; blacklisted?: boolean }>): FakeLibrary {
    const records = new Map((initial ?? []).map(r => [r.id, r]));
    const saveActor = vi.fn(async (r: { id: string }) => { records.set(r.id, r); });
    const setFavorited = vi.fn(async (id: string, v: boolean) => { records.get(id)!.favorited = v; });
    const setBlacklisted = vi.fn(async (id: string, v: boolean) => { records.get(id)!.blacklisted = v; });
    return {
        records, saveActor, setFavorited, setBlacklisted,
        port: {
            getActorById: async (id: string) => records.get(id) ?? null,
            saveActor: saveActor as never,
            setFavorited,
            setBlacklisted,
        },
    };
}

function fakeSubscriptions(initial: string[] = []) {
    const subs = new Set(initial);
    const addSubscription = vi.fn(async (id: string) => {
        if (subs.has(id)) throw new Error('演员 x 已经订阅');
        subs.add(id);
    });
    const removeSubscription = vi.fn(async (id: string) => { subs.delete(id); });
    return {
        subs, addSubscription, removeSubscription,
        port: {
            getSubscriptions: async () => [...subs].map(actorId => ({ actorId, actorName: 'x', subscribedAt: 1, enabled: true })),
            addSubscription,
            removeSubscription,
        },
    };
}

function controllerFor(options: { enabled?: boolean; library?: FakeLibrary; subs?: ReturnType<typeof fakeSubscriptions> }) {
    const library = options.library ?? fakeLibrary();
    const subs = options.subs ?? fakeSubscriptions();
    const notify = vi.fn();
    const controller = createActorPageActions({
        siteId: 'javbus',
        isEnabled: () => options.enabled ?? true,
        library: library.port,
        subscriptions: subs.port,
        notify,
    });
    return { controller, library, subs, notify };
}

function buttons(): Record<string, HTMLAnchorElement> {
    const out: Record<string, HTMLAnchorElement> = {};
    for (const btn of [...document.querySelectorAll<HTMLAnchorElement>('[data-x-apa-action]')]) {
        out[btn.getAttribute('data-x-apa-action')!] = btn;
    }
    return out;
}

async function settle(): Promise<void> {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

beforeEach(() => { document.head.innerHTML = ''; });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('JavBus 演员页操作按钮（收藏/拉黑/订阅）', () => {
    it('门控关：不注入任何按钮', async () => {
        const page = parseActorPage();
        const { controller } = controllerFor({ enabled: false });
        controller.update(page);
        await settle();
        expect(document.querySelector('[data-x-apa-action]')).toBeNull();
    });

    it('演员页门控开：三按钮落页头宿主，身份键带站点前缀', async () => {
        const page = parseActorPage();
        expect(page.snapshot.subject?.externalId).toBe(starId);
        const { controller } = controllerFor({ enabled: true });
        controller.update(page);
        await settle();
        const btns = buttons();
        expect(Object.keys(btns).sort()).toEqual(['blacklist', 'favorite', 'subscribe']);
        expect(btns.favorite!.textContent).toBe('收藏');
        expect(btns.blacklist!.textContent).toBe('拉黑');
        expect(btns.subscribe!.textContent).toBe('订阅新作品');
        expect(document.querySelector('.avatar-box .photo-info [data-x-apa-action]')).not.toBeNull();
    });

    it('非演员页（列表 kind=list）不注入', async () => {
        document.body.innerHTML = `<div id="waterfall">${javbusCard()}</div>`;
        const page = createSiteRegistry([{ adapter: javbusAdapter, origins: [javbusOrigin] }])
            .parse({ url: `${javbusOrigin}/`, document, pageInstanceId: 'apa-test' });
        const { controller } = controllerFor({ enabled: true });
        controller.update(page);
        await settle();
        expect(document.querySelector('[data-x-apa-action]')).toBeNull();
    });

    it('重复 update 幂等：不重复注入', async () => {
        const page = parseActorPage();
        const { controller } = controllerFor({ enabled: true });
        controller.update(page);
        await settle();
        controller.update(page);
        await settle();
        expect(document.querySelectorAll('[data-x-apa-action]').length).toBe(3);
    });

    it('点拉黑：先落演员库记录（前缀键），再置黑并提示', async () => {
        const page = parseActorPage();
        const { controller, library, notify } = controllerFor({ enabled: true });
        controller.update(page);
        await settle();
        buttons().blacklist!.click();
        await settle();
        expect(library.saveActor).toHaveBeenCalledTimes(1);
        const saved = library.saveActor.mock.calls[0]![0];
        expect(saved.id).toBe(namespacedId);
        expect(saved.name).toBe('Actor A');
        expect(saved.profileUrl).toBe(actorUrl);
        expect(library.setBlacklisted).toHaveBeenCalledWith(namespacedId, true);
        expect(notify).toHaveBeenCalledWith('已拉黑该演员', 'success');
        expect(buttons().blacklist!.textContent).toBe('取消拉黑');
    });

    it('点收藏：absent 记录视为未收藏，点击落库并置收藏', async () => {
        const page = parseActorPage();
        const { controller, library } = controllerFor({ enabled: true });
        controller.update(page);
        await settle();
        buttons().favorite!.click();
        await settle();
        expect(library.saveActor).toHaveBeenCalledTimes(1);
        expect(library.setFavorited).toHaveBeenCalledWith(namespacedId, true);
    });

    it('已收藏记录（favorited 缺省=已收藏）：按钮初始显示取消收藏，点击显式置 false', async () => {
        const library = fakeLibrary([{ id: namespacedId, name: 'Actor A' }]);
        const page = parseActorPage();
        const { controller } = controllerFor({ enabled: true, library });
        controller.update(page);
        await settle();
        expect(buttons().favorite!.textContent).toBe('取消收藏');
        buttons().favorite!.click();
        await settle();
        expect(library.saveActor).not.toHaveBeenCalled();
        expect(library.setFavorited).toHaveBeenCalledWith(namespacedId, false);
    });

    it('点订阅：演员库存在才允许订阅；已订阅态点取消', async () => {
        const library = fakeLibrary([{ id: namespacedId, name: 'Actor A' }]);
        const subs = fakeSubscriptions([namespacedId]);
        const page = parseActorPage();
        const { controller } = controllerFor({ enabled: true, library, subs });
        controller.update(page);
        await settle();
        expect(buttons().subscribe!.textContent).toBe('取消订阅');
        buttons().subscribe!.click();
        await settle();
        expect(subs.removeSubscription).toHaveBeenCalledWith(namespacedId);
        expect(subs.addSubscription).not.toHaveBeenCalled();
    });

    it('订阅抛「已经订阅」：吞掉并提示 info，不报操作失败', async () => {
        const library = fakeLibrary([{ id: namespacedId, name: 'Actor A' }]);
        const subs = fakeSubscriptions();
        subs.addSubscription.mockImplementation(async () => { throw new Error('演员 Actor A 已经订阅'); });
        const page = parseActorPage();
        const { controller, notify } = controllerFor({ enabled: true, library, subs });
        controller.update(page);
        await settle();
        buttons().subscribe!.click();
        await settle();
        expect(notify).toHaveBeenCalledWith('该演员已在订阅列表', 'info');
        expect(notify).not.toHaveBeenCalledWith('操作失败', 'error');
    });
});

describe('installer 注册面（#25）', () => {
    it('actorPageActions 已登记：assembleOn javbus，features 演员操作按钮 sites 含 javbus', () => {
        const installer = ENHANCEMENT_INSTALLERS.find(item => item.id === 'actorPageActions');
        expect(installer).toBeDefined();
        expect(installer!.assembleOn).toEqual(['javbus']);
        expect(installer!.features).toEqual([expect.objectContaining({ feature: '演员操作按钮', sites: ['javbus'] })]);
    });
});
