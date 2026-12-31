/**
 * @file actorRemarksJavbus.test.ts
 * @description JavBus「演员备注」挂载测试（演员页头部 + 详情页演员链接）。
 *   三态：有备注（徽章字段 28/160cm/B/引退）、无备注（Wiki/xslist 外链）、开关关（无节点，且撤除已挂节点）；
 *   另锁骨架先行、幂等、与 actorPageActions 按钮容器/detailActorNameMarks 🔔 并存不遮挡、installer 登记。
 *   mock 沿用现有模式：tests/fixtures/javbus.ts 合成夹具 + createSiteRegistry 解析
 *   （与 actorPageActionsJavbus/detailActorNameMarks 测试同一套）。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { javbusActorPage, javbusDetail, javbusOrigin } from '../fixtures/javbus';
import { createSiteRegistry } from '../../apps/extension/src/features/siteSupport/application/siteRegistry';
import { javbusAdapter } from '../../apps/extension/src/features/siteSupport/adapters/javbus';
import { createActorRemarksJavbusMount } from '../../apps/extension/src/features/actorRemarks/javbusMount';
import { actorPageRemarksInstaller, isActorPageRemarksEnabled } from '../../apps/extension/src/apps/content/installers/actorPageRemarks';
import { ENHANCEMENT_INSTALLERS } from '../../apps/extension/src/apps/content/installers';
import { ENHANCEMENT_FEATURE_META } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/_shared';
import type { ActorRemarks } from '../../apps/extension/src/features/actorRemarks';
import type { SitePage } from '../../apps/extension/src/features/siteSupport/domain/types';
import type { ExtensionSettings } from '../../apps/extension/src/types';

const starId = '2mV8DnmRj';
const actorUrl = `${javbusOrigin}/star/${starId}`;
const detailUrl = `${javbusOrigin}/SSIS-001`;
const actorHref = `${javbusOrigin}/star/${starId}`;

const DATA: ActorRemarks = {
    name: 'Actor A',
    age: 28,
    heightCm: 160,
    cup: 'B',
    retired: true,
    wikiUrl: 'https://ja.wikipedia.org/wiki/Actor_A',
    source: 'wikipedia',
    fetchedAt: 1700000000000,
};

function settingsOf(videoEnhancement: Record<string, unknown> = {}): ExtensionSettings {
    return { videoEnhancement: { enabled: true, enableActorRemarks: true, actorRemarksTaskTimeoutSeconds: 10, ...videoEnhancement } };
}

interface HarnessOptions {
    enabled?: boolean;
    settings?: ExtensionSettings;
    data?: ActorRemarks | null;
    fail?: boolean;
    /** 提供则接管取数（骨架先行用例）。 */
    getActorRemarks?: (name: string, settings?: ExtensionSettings, deadlineMs?: number) => Promise<ActorRemarks | null>;
}

function harness(options: HarnessOptions = {}) {
    const getActorRemarks = options.getActorRemarks ?? vi.fn(async () => {
        if (options.fail) throw new Error('HTTP 403');
        return options.data === undefined ? DATA : options.data;
    });
    const controller = createActorRemarksJavbusMount({
        siteId: 'javbus',
        isEnabled: () => options.enabled ?? true,
        getSettings: () => options.settings ?? settingsOf(),
        service: { getActorRemarks },
    });
    return { controller, getActorRemarks };
}

function parsePage(url: string): SitePage {
    return createSiteRegistry([{ adapter: javbusAdapter, origins: [javbusOrigin] }])
        .parse({ url, document, pageInstanceId: 'arm-javbus-test' });
}

async function flush(): Promise<void> {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

function actorBadge(): HTMLElement | null {
    // 两种模式都查：inline=徽章类（JavDB 演员页现有类），panel=块级卡片（id 标识），与 buildActorRemarksNode 同口径
    return document.querySelector<HTMLElement>('.jdb-actor-remarks-inline.actor-page, #enhanced-actor-remarks-actorpage');
}

function anchorOf(): HTMLAnchorElement | null {
    return Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).find(a => a.href === actorHref) ?? null;
}

beforeEach(() => {
    document.body.innerHTML = '';
});

describe('演员备注 · JavBus 演员页（/star/<id>）', () => {
    it('有备注：页头宿主内挂徽章（年龄/身高/罩杯/引退），样式沿用 JavDB 备注徽章类', async () => {
        document.body.innerHTML = javbusActorPage(starId);
        const page = parsePage(actorUrl);
        expect(page.snapshot.kind).toBe('actor');
        const { controller, getActorRemarks } = harness({ data: DATA });
        controller.update(page);
        await flush();
        const badge = actorBadge();
        expect(badge).not.toBeNull();
        expect(badge?.textContent).toContain('28');
        expect(badge?.textContent).toContain('160cm');
        expect(badge?.textContent).toContain('B');
        expect(badge?.textContent).toContain('引退');
        // 挂在适配器声明的页头宿主内（与演员操作按钮同宿主）
        expect(document.querySelector('.avatar-box .photo-info')?.contains(badge)).toBe(true);
        // 备注查询以演员名为键（与 JavDB 侧同口径），带抓取截止时间
        expect(getActorRemarks).toHaveBeenCalledWith('Actor A', expect.objectContaining({ videoEnhancement: expect.objectContaining({ enableActorRemarks: true }) }), expect.any(Number));
    });

    it('无备注：查询成功但无字段 → 徽章位给 Wiki/xslist 外链', async () => {
        document.body.innerHTML = javbusActorPage(starId);
        const page = parsePage(actorUrl);
        const { controller } = harness({ data: null });
        controller.update(page);
        await flush();
        const badge = actorBadge();
        expect(badge).not.toBeNull();
        const links = Array.from(badge?.querySelectorAll('a') ?? []);
        expect(links.map(a => a.textContent)).toEqual(['Wiki', 'xslist']);
        expect(decodeURIComponent(links[0].getAttribute('href') || '')).toBe('https://ja.wikipedia.org/wiki/Actor A');
    });

    it('开关关：不挂节点；先开后关时撤除已挂节点', async () => {
        document.body.innerHTML = javbusActorPage(starId);
        const page = parsePage(actorUrl);
        const { controller } = harness({ enabled: false, data: DATA });
        controller.update(page);
        await flush();
        expect(actorBadge()).toBeNull();
        expect(document.getElementById('enhanced-actor-remarks-actorpage')).toBeNull();
        // 先开：挂上；后关：撤除（与页内播放「关掉时自己撤干净」同语义）
        const on = harness({ enabled: true, data: DATA });
        on.controller.update(page);
        await flush();
        expect(actorBadge()).not.toBeNull();
        const off = harness({ enabled: false, data: DATA });
        off.controller.update(page);
        await flush();
        expect(actorBadge()).toBeNull();
    });

    it('骨架先行：取数未回时先挂 loading 节点，回包后原地换徽章', async () => {
        document.body.innerHTML = javbusActorPage(starId);
        const page = parsePage(actorUrl);
        let resolveFetch: ((value: ActorRemarks | null) => void) | null = null;
        const getActorRemarks = vi.fn(() => new Promise<ActorRemarks | null>(resolve => { resolveFetch = resolve; }));
        const { controller } = harness({ getActorRemarks });
        controller.update(page);
        // 同步断言：loading 节点已挂（不等取数）
        const loading = actorBadge();
        expect(loading).not.toBeNull();
        expect(loading?.textContent).toContain('…');
        resolveFetch?.(DATA);
        await flush();
        expect(actorBadge()?.textContent).toContain('28');
        expect(actorBadge()?.textContent).toContain('引退');
    });

    it('幂等：重复 update 不重复挂节点', async () => {
        document.body.innerHTML = javbusActorPage(starId);
        const page = parsePage(actorUrl);
        const { controller } = harness({ data: DATA });
        controller.update(page);
        await flush();
        expect(actorBadge()).not.toBeNull();
        controller.update(page);
        await flush();
        expect(document.querySelectorAll('.jdb-actor-remarks-inline.actor-page, #enhanced-actor-remarks-actorpage').length).toBe(1);
    });

    it('与演员操作按钮并存：按钮容器与徽章同在页头宿主内，互不遮挡', async () => {
        document.body.innerHTML = javbusActorPage(starId);
        const page = parsePage(actorUrl);
        const host = document.querySelector('.avatar-box .photo-info');
        expect(host).not.toBeNull();
        // 模拟 actorPageActions 已挂按钮容器（同宿主）
        const buttons = document.createElement('span');
        buttons.className = 'x-actor-page-actions';
        host?.appendChild(buttons);
        const { controller } = harness({ data: DATA });
        controller.update(page);
        await flush();
        expect(host?.querySelector('.x-actor-page-actions')).not.toBeNull();
        const badge = actorBadge();
        expect(badge).not.toBeNull();
        expect(host?.contains(badge)).toBe(true);
    });

    it('inline 模式：徽章类沿用 JavDB 演员页现有类（jdb-actor-remarks-inline actor-page）', async () => {
        document.body.innerHTML = javbusActorPage(starId);
        const page = parsePage(actorUrl);
        const { controller } = harness({ data: DATA, settings: settingsOf({ actorRemarksMode: 'inline' }) });
        controller.update(page);
        await flush();
        const badge = document.querySelector('.jdb-actor-remarks-inline.actor-page');
        expect(badge).not.toBeNull();
        expect(badge?.textContent).toContain('28');
        expect(badge?.textContent).toContain('引退');
    });
});

describe('演员备注 · JavBus 详情页演员链接', () => {
    it('演员锚点后挂徽章（有备注），与锚点标记样式并存', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parsePage(detailUrl);
        expect(page.snapshot.kind).toBe('detail');
        const { controller } = harness({ data: DATA });
        controller.update(page);
        await flush();
        const anchor = anchorOf();
        expect(anchor).not.toBeNull();
        const badge = actorBadge();
        expect(badge).not.toBeNull();
        // 徽章是锚点的行内兄弟节点（与 JavDB 详情页 afterend 同位）
        const siblings = [anchor?.nextElementSibling, anchor?.nextElementSibling?.nextElementSibling];
        expect(siblings).toContain(badge);
        expect(badge?.textContent).toContain('28');
    });

    it('与 detailActorNameMarks 的 🔔 徽章并存：两者都是锚点后的行内节点', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parsePage(detailUrl);
        const anchor = anchorOf();
        // 模拟 detailActorNameMarks 先落 🔔（afterend 行内节点）
        const sub = document.createElement('span');
        sub.className = 'x-ap-actor-sub';
        sub.textContent = '🔔';
        anchor?.insertAdjacentElement('afterend', sub);
        const { controller } = harness({ data: DATA });
        controller.update(page);
        await flush();
        // 徽章 afterend 插在锚点与 🔔 之间：两者都是锚点后的行内兄弟节点，互不遮挡
        const badge = actorBadge();
        expect(badge).not.toBeNull();
        expect(anchor?.nextElementSibling).toBe(badge);
        expect(badge?.nextElementSibling?.className).toContain('x-ap-actor-sub');
    });

    it('开关关：详情锚点不挂徽章', async () => {
        document.body.innerHTML = javbusDetail();
        const page = parsePage(detailUrl);
        const { controller } = harness({ enabled: false, data: DATA });
        controller.update(page);
        await flush();
        expect(actorBadge()).toBeNull();
    });
});

describe('演员备注 · JavBus installer 登记', () => {
    it('installer 已注册：id=actorPageRemarks，仅 JavBus 装配，功能卡=演员备注', () => {
        const installer = ENHANCEMENT_INSTALLERS.find(i => i.id === 'actorPageRemarks');
        expect(installer).toBeDefined();
        expect(installer?.assembleOn).toEqual(['javbus']);
        expect(installer?.features.map(f => f.feature)).toEqual(['演员备注']);
        expect(installer?.features[0]?.sites).toEqual(['javbus']);
        expect(actorPageRemarksInstaller.id).toBe('actorPageRemarks');
    });

    it('META 功能卡适用站点已登记 JavBus（一致性机判依赖）', () => {
        expect(ENHANCEMENT_FEATURE_META['演员备注']?.sites).toBe('JavDB + JavBus');
    });

    it('门控：主开关开+子开关开才放行（offByDefault，与 JavDB 侧同一开关）', () => {
        expect(isActorPageRemarksEnabled(settingsOf())).toBe(true);
        expect(isActorPageRemarksEnabled(settingsOf({ enableActorRemarks: false }))).toBe(false);
        expect(isActorPageRemarksEnabled(settingsOf({ enabled: false }))).toBe(false);
        expect(isActorPageRemarksEnabled({ videoEnhancement: {} })).toBe(false);
    });
});
