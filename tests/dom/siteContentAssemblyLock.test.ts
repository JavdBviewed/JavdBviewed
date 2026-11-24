/**
 * @file siteContentAssemblyLock.test.ts
 * @description WP-0 行为锁：siteContent 八个增强 controller 在 javdb/javbus/missav 三站点的
 *              装配、页面更新、设置流、焦点刷新与释放调用序列逐条锁定。
 *              注册表重构前后本文件必须同样为绿——它是「行为零变化」硬闸。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { createContentSiteRegistry } from '../../apps/extension/src/apps/shared/siteRegistry';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

const events = vi.hoisted(() => [] as string[]);

function simplify(value: object | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const source = (value ?? {}) as Record<string, unknown>;
    for (const key of ['enabled', 'sortMode', 'showStatusBadge', 'enableStatusQuickAction']) if (key in source) out[key] = source[key];
    return out;
}
function handle(prefix: string, extras: string[] = []) {
    const methods: Record<string, unknown> = {
        update: (page: { snapshot: { kind: string } }) => events.push(`${prefix}.update:${page.snapshot.kind}`),
        refresh: () => events.push(`${prefix}.refresh`),
        dispose: () => events.push(`${prefix}.dispose`),
    };
    for (const name of extras) methods[name] = (...args: unknown[]) => events.push(`${prefix}.${name}(${args.map(a => JSON.stringify(simplify(a as object))).join(',')})`);
    return methods;
}

vi.mock('../../apps/extension/src/features/workMetadata', async importOriginal => { const actual = await importOriginal<Record<string, unknown>>(); return { ...actual,
    createMovieStatusController: vi.fn(() => { events.push('create:movieStatus'); return handle('MS'); }),
    createMovieCardStatusController: vi.fn((listEnhancement: object, display: object) => {
        events.push(`create:movieCards(${JSON.stringify(simplify(listEnhancement))},${JSON.stringify(simplify(display))})`);
        return handle('MC', ['configure']);
    }),
    createSourceMovieCaptureController: vi.fn(() => { events.push('create:sourceMovies'); return handle('SM'); }),
    createCollectionFavoriteController: vi.fn(() => { events.push('create:collectionFavorites'); return handle('CF'); }),
}; });
vi.mock('../../apps/extension/src/features/sourceSubscriptions', async importOriginal => { const actual = await importOriginal<Record<string, unknown>>(); return { ...actual,
    createActorSubscriptionController: vi.fn(() => { events.push('create:actorSubscriptions'); return handle('AS'); }),
    captureSourceActorPage: vi.fn(() => ({ captured: true })),
}; });
vi.mock('../../apps/extension/src/features/magnets/ui/nativeMagnetController', async importOriginal => { const actual = await importOriginal<Record<string, unknown>>(); return { ...actual,
    createNativeMagnetController: vi.fn((config: object) => {
        events.push(`create:nativeMagnets(${JSON.stringify(simplify(config))})`);
        return handle('NM', ['configure']);
    }),
}; });
vi.mock('../../apps/extension/src/features/siteAdRemoval', async importOriginal => { const actual = await importOriginal<Record<string, unknown>>(); return { ...actual,
    applyJavbusSiteAdRemoval: vi.fn((config: object) => {
        events.push(`adRemoval.apply(${JSON.stringify(simplify(config))})`);
        return () => events.push('adRemoval.dispose');
    }),
}; });
vi.mock('../../apps/extension/src/features/contentFilter', async importOriginal => { const actual = await importOriginal<Record<string, unknown>>(); return { ...actual,
    contentFilterManager: {
        updateConfig: vi.fn(() => events.push('contentFilter.updateConfig')),
        updateKeywordRules: vi.fn(() => events.push('contentFilter.updateKeywordRules')),
        initialize: vi.fn(() => { events.push('contentFilter.initialize'); return Promise.resolve(); }),
        destroy: vi.fn(() => events.push('contentFilter.destroy')),
        cancelInitialization: vi.fn(() => events.push('contentFilter.cancelInitialization')),
    },
}; });
vi.mock('../../apps/extension/src/features/detailEntryPanel', async importOriginal => { const actual = await importOriginal<Record<string, unknown>>(); return { ...actual,
    createDetailEntryPanelController: vi.fn(() => { events.push('create:detailEntryPanel'); return {
        update: (page: { snapshot: { kind: string } }) => events.push(`DEP.update:${page.snapshot.kind}`),
        configure: (next: object) => events.push(`DEP.configure(${JSON.stringify(simplify(next))})`),
        dispose: () => events.push('DEP.dispose'),
    }; }),
}; });
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const busMarkup = `<div id="waterfall">${['ABC-001', 'XYZ-002'].map(id => `<div class="item" data-test-id="${id}"><a class="movie-box" href="/${id}"><div class="photo-info"><date>${id}</date></div></a></div>`).join('')}</div>`;
const missavMarkup = '<div><div class="thumbnail"><a class="text-secondary" href="/en/abc-001">ABC-001</a><img src="/cover.jpg"></div></div>';
const javdbDetailMarkup = '<h2 class="title is-4"><strong>ABC-001</strong><span class="current-title">JavDB title</span></h2><div class="movie-panel-info"><div class="panel-block"><strong>Released Date:</strong><span class="value">2024-02-29</span></div><div class="panel-block"><strong>Duration:</strong><span class="value">120 minute(s)</span></div></div>';

let listener: ((message: { type?: string }) => void) | undefined;
let dispose: (() => void) | undefined;

function settings(primarySite: 'javbus' | 'missav' | 'javdb') {
    const value = structuredClone(DEFAULT_SETTINGS);
    const origin = window.location.origin;
    const hosts: Record<string, string> = { javbus: 'https://www.javbus.com', javdb: 'https://javdb.com', missav: 'https://missav.ws' };
    for (const key of ['javbus', 'javdb', 'missav'] as const) value.routes[key] = { primary: key === primarySite ? origin : hosts[key], alternatives: [] };
    value.emby.recognitionEnabled = false;
    value.userExperience.enableMagnetSearch = true;
    value.userExperience.enableSourceInfoPanel = true; // 2026-11-22 面板默认关；本文件锁全局装配序列，显式开面板
    value.userExperience.enableContentFilter = false; // 本文件锁的是主干既有装配序列；内容过滤默认开启后的新装配支路由下面那条用例单独锁
    return value;
}

async function startSite(scenario: 'javbus' | 'missav' | 'javdb') {
    dispose?.(); dispose = undefined; events.length = 0;
    const current = settings(scenario);
    vi.mocked(getSettings).mockResolvedValue(current as never);
    if (scenario === 'javbus') { history.replaceState(null, '', '/'); document.body.innerHTML = busMarkup; }
    if (scenario === 'missav') { history.replaceState(null, '', '/en'); document.body.innerHTML = missavMarkup; }
    if (scenario === 'javdb') { history.replaceState(null, '', '/v/ABC-001'); document.body.innerHTML = javdbDetailMarkup; }
    const page = createContentSiteRegistry(current).parse({ url: location.href, document, pageInstanceId: `lock-${scenario}` });
    expect(page.snapshot.kind).not.toBe('unsupported');
    dispose = startSiteContent(current as never, { kind: 'site', page }, scenario === 'javdb' ? { stateControls: false } : {});
    await vi.advanceTimersByTimeAsync(0);
}

async function sendSettingsUpdated() { listener?.({ type: 'settings-updated' }); await vi.advanceTimersByTimeAsync(0); }

describe('siteContent assembly lock (WP-0 behavior gate)', () => {
    beforeEach(() => {
        vi.useFakeTimers(); events.length = 0; listener = undefined;
        vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation((fn) => { listener = fn as never; });
    });
    afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); document.body.replaceChildren(); history.replaceState(null, '', '/'); });

    it('javbus：装配/双轮更新/焦点刷新/设置流/释放序列全量锁定', async () => {
        await startSite('javbus');
        expect(events.slice()).toEqual([
            'create:movieStatus',
            'create:movieCards',
            'create:actorSubscriptions',
            'create:sourceMovies',
            'create:nativeMagnets',
            'adRemoval.apply',
            'contentFilter.destroy',
            'create:collectionFavorites',
            'create:detailEntryPanel',
            'MS.update:list', 'MC.update:list', 'CF.update:list', 'AS.update:list', 'DEP.update:list', 'SM.update:list', 'NM.update:list',
            'MS.update:list', 'MC.update:list', 'CF.update:list', 'AS.update:list', 'DEP.update:list', 'SM.update:list', 'NM.update:list',
        ].map((e, i) => (i === 1 ? expect.any(String) : i === 4 ? expect.any(String) : i === 5 ? expect.any(String) : e)) as string[]);
        events.length = 0;
        window.dispatchEvent(new Event('focus'));
        expect(events.slice()).toEqual(['MS.refresh', 'MC.refresh', 'AS.refresh']);
        events.length = 0;
        await sendSettingsUpdated();
        expect(events.slice()).toEqual([
            'CF.dispose', 'MC.configure', 'NM.configure', 'contentFilter.destroy', 'adRemoval.dispose', 'adRemoval.apply',
            'DEP.configure({})',
            'MS.update:list', 'MC.update:list', 'CF.update:list', 'AS.update:list', 'DEP.update:list', 'SM.update:list', 'NM.update:list',
            'MS.update:list', 'MC.update:list', 'CF.update:list', 'AS.update:list', 'DEP.update:list', 'SM.update:list', 'NM.update:list',
        ].map((e, i) => (i === 1 || i === 2 || i === 5 ? expect.any(String) : e)) as string[]);
        events.length = 0;
        dispose?.();
        expect(events.slice()).toEqual(['MS.dispose', 'MC.dispose', 'SM.dispose', 'NM.dispose', 'adRemoval.dispose', 'CF.dispose', 'AS.dispose', 'contentFilter.cancelInitialization', 'DEP.dispose']);
    });

    it('javbus：内容过滤默认开启时走引擎装配支路（WP-3 翻默认）', async () => {
        const current = settings('javbus');
        current.userExperience.enableContentFilter = true;
        vi.mocked(getSettings).mockResolvedValue(current as never);
        history.replaceState(null, '', '/'); document.body.innerHTML = busMarkup;
        const page = createContentSiteRegistry(current).parse({ url: location.href, document, pageInstanceId: 'lock-filter-on' });
        expect(page.snapshot.kind).not.toBe('unsupported');
        dispose = startSiteContent(current as never, { kind: 'site', page });
        await vi.advanceTimersByTimeAsync(0);
        const seq = events.slice();
        expect(seq).not.toContain('contentFilter.destroy');
        const order = ['contentFilter.updateConfig', 'contentFilter.updateKeywordRules', 'contentFilter.initialize', 'create:collectionFavorites'];
        expect(order.map(name => seq.indexOf(name))).toEqual(order.map((_, i) => seq.indexOf(order[0]) + i));
        expect(seq.indexOf('contentFilter.initialize')).toBeLessThan(seq.length);
    });

    it('missav：与 javbus 同序列但无去广告环节', async () => {
        await startSite('missav');
        expect(events.some(e => e.includes('adRemoval'))).toBe(false);
        expect(events.slice()).toEqual([
            'create:movieStatus',
            'create:movieCards',
            'create:actorSubscriptions',
            'create:sourceMovies',
            'create:nativeMagnets',
            'create:collectionFavorites',
            'create:detailEntryPanel',
            'MS.update:list', 'MC.update:list', 'CF.update:list', 'AS.update:list', 'DEP.update:list', 'SM.update:list', 'NM.update:list',
            'MS.update:list', 'MC.update:list', 'CF.update:list', 'AS.update:list', 'DEP.update:list', 'SM.update:list', 'NM.update:list',
        ].map((e, i) => (i === 1 || i === 4 ? expect.any(String) : e)) as string[]);
        events.length = 0;
        await sendSettingsUpdated();
        expect(events.slice().map(e => e.split('(')[0])).toEqual(['CF.dispose', 'MC.configure', 'NM.configure', 'DEP.configure', 'MS.update:list', 'MC.update:list', 'CF.update:list', 'AS.update:list', 'DEP.update:list', 'SM.update:list', 'NM.update:list', 'MS.update:list', 'MC.update:list', 'CF.update:list', 'AS.update:list', 'DEP.update:list', 'SM.update:list', 'NM.update:list']);
        events.length = 0;
        dispose?.();
        expect(events.slice()).toEqual(['MS.dispose', 'MC.dispose', 'SM.dispose', 'NM.dispose', 'CF.dispose', 'AS.dispose', 'DEP.dispose']);
    });

    it('javdb：stateControls=false 全装配但 gated 更新/刷新被闸、设置流无去广告重建', async () => {
        await startSite('javdb');
        expect(events.some(e => e.includes('adRemoval'))).toBe(false);
        expect(events.slice()).toEqual([
            'create:movieStatus',
            'create:movieCards',
            'create:actorSubscriptions',
            'create:sourceMovies',
            'create:nativeMagnets',
            'create:collectionFavorites',
            'SM.update:detail', 'NM.update:detail',
            'SM.update:detail', 'NM.update:detail',
        ].map((e, i) => (i === 1 || i === 4 ? expect.any(String) : e)) as string[]);
        events.length = 0;
        window.dispatchEvent(new Event('focus'));
        expect(events.slice()).toEqual([]);
        events.length = 0;
        await sendSettingsUpdated();
        expect(events.slice().map(e => e.split('(')[0])).toEqual(['CF.dispose', 'MC.configure', 'NM.configure', 'SM.update:detail', 'NM.update:detail', 'SM.update:detail', 'NM.update:detail']);
        events.length = 0;
        dispose?.();
        expect(events.slice()).toEqual(['MS.dispose', 'MC.dispose', 'SM.dispose', 'NM.dispose', 'CF.dispose', 'AS.dispose']);
    });

    it('创建参数锁定：NM 启用旗标按站点门控、MC 收到列表与显示配置拷贝、去广告透传总开关', async () => {
        await startSite('javbus');
        const nmBus = events.find(e => e.startsWith('create:nativeMagnets'));
        const mcBus = events.find(e => e.startsWith('create:movieCards'));
        const adBus = events.find(e => e.startsWith('adRemoval.apply'));
        expect(nmBus).toContain('"enabled"');
        expect(adBus).toContain('"enabled":true');
        expect(mcBus).toContain('"enableStatusQuickAction"');
        expect(events).toContain('create:detailEntryPanel');
        await startSite('missav');
        expect(events.find(e => e.startsWith('create:nativeMagnets'))).toBe(nmBus);
        expect(events).toContain('create:detailEntryPanel');
        await startSite('javdb');
        const nmJavdb = events.find(e => e.startsWith('create:nativeMagnets'));
        expect(nmJavdb).not.toBe(nmBus);
        expect(nmJavdb).toContain('"enabled":false');
        expect(events.some(e => e.includes('adRemoval'))).toBe(false);
        expect(events.some(e => e.includes('detailEntryPanel'))).toBe(false);
    });
});
