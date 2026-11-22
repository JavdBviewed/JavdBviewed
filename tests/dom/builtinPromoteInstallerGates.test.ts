/**
 * 内置升格 #5/#6/#7/#3：installer 门控消费用例（2026-11-19 Batch B）。
 * 关=update 不触达 controller（仅释放）、refresh 不装配、reconfigure 关即释放；
 * 开（默认）=事件序列与升格前逐字一致（装配锁 siteContentAssemblyLock 另护全局序列）。
 * 右键后台开新标签：installer 归一化传门（缺键=开，修复裸对象 falsy=关 的缺陷 D8）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const events = vi.hoisted(() => [] as string[]);

vi.mock('../../apps/extension/src/features/workMetadata', async importOriginal => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual,
        createSourceMovieCaptureController: vi.fn(() => ({
            update: () => events.push('SM.update'),
            dispose: () => events.push('SM.dispose'),
        })),
        createCollectionFavoriteController: vi.fn(() => ({
            update: () => events.push('CF.update'),
            dispose: () => events.push('CF.dispose'),
        })),
    };
});
vi.mock('../../apps/extension/src/features/sourceSubscriptions', async importOriginal => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual,
        createActorSubscriptionController: vi.fn(() => ({
            update: () => events.push('AS.update'),
            refresh: () => events.push('AS.refresh'),
            dispose: () => events.push('AS.dispose'),
        })),
    };
});
vi.mock('../../apps/extension/src/features/listEnhancement/ui/listClickBehavior', async importOriginal => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual,
        createListClickBehaviorController: vi.fn(() => ({
            update: () => events.push('LCB.update'),
            reconfigure: (config: any) => events.push(`LCB.reconfigure(${JSON.stringify(config)})`),
            dispose: () => events.push('LCB.dispose'),
        })),
    };
});

import { ENHANCEMENT_INSTALLERS } from '../../apps/extension/src/apps/content/installers';

const ctxStub = { refreshStatuses: () => {} } as any;
const actorPage = { snapshot: { kind: 'actor' } } as any;

function installerById(id: string) {
    const found = ENHANCEMENT_INSTALLERS.find(i => i.id === id);
    if (!found) throw new Error(`installer missing: ${id}`);
    return found;
}

function uxSettings(key: string, value: boolean | undefined) {
    return { userExperience: value === undefined ? {} : { [key]: value } } as any;
}

describe('installer 门控：演员订阅入口', () => {
    beforeEach(() => { events.length = 0; });

    it('存量无键=开：update/refresh 正常触达', () => {
        const handle = installerById('actorSubscriptions').create(ctxStub, uxSettings('enableActorSubscriptionPanel', undefined));
        handle.update(actorPage);
        handle.refresh?.();
        expect(events).toEqual(['AS.update', 'AS.refresh']);
        handle.dispose();
    });

    it('关=update 仅释放不装配，refresh 不触达；reconfigure 关即释放', () => {
        const handle = installerById('actorSubscriptions').create(ctxStub, uxSettings('enableActorSubscriptionPanel', false));
        handle.update(actorPage);
        handle.refresh?.();
        expect(events).toEqual(['AS.dispose']);
        handle.reconfigure?.(uxSettings('enableActorSubscriptionPanel', false));
        handle.update(actorPage);
        expect(events.filter(e => e === 'AS.update')).toHaveLength(0);
        handle.reconfigure?.(uxSettings('enableActorSubscriptionPanel', true));
        handle.update(actorPage);
        expect(events).toContain('AS.update');
        handle.dispose();
    });
});

describe('installer 门控：来源资料面板（2026-11-22 默认关闭，无键=关）', () => {
    beforeEach(() => { events.length = 0; });

    it('无键=不注入面板：update 仅释放不装配', () => {
        const handle = installerById('sourceMovies').create(ctxStub, uxSettings('enableSourceInfoPanel', undefined));
        handle.update({ snapshot: { kind: 'detail' } } as any);
        expect(events).toEqual(['SM.dispose']);
    });

    it('显式 true=注入：update 正常触达', () => {
        const handle = installerById('sourceMovies').create(ctxStub, uxSettings('enableSourceInfoPanel', true));
        handle.update({ snapshot: { kind: 'detail' } } as any);
        expect(events).toEqual(['SM.update']);
    });

    it('显式 false=update 仅释放不采集；reconfigure 开后再 update 恢复装配', () => {
        const handle = installerById('sourceMovies').create(ctxStub, uxSettings('enableSourceInfoPanel', false));
        handle.update({ snapshot: { kind: 'detail' } } as any);
        expect(events).toEqual(['SM.dispose']);
        handle.reconfigure?.(uxSettings('enableSourceInfoPanel', true));
        handle.update({ snapshot: { kind: 'detail' } } as any);
        expect(events).toEqual(['SM.dispose', 'SM.update']);
    });
});

describe('installer 门控：原站收藏导入面板', () => {
    beforeEach(() => { events.length = 0; });

    it('关=update 释放且不重建；reconfigure 保持「设置变更即释放」原语义', () => {
        const handle = installerById('collectionFavorites').create(ctxStub, uxSettings('enableFavoriteImportPanel', false));
        handle.update({ snapshot: { kind: 'collection' } } as any);
        expect(events).toEqual(['CF.dispose']);
        handle.reconfigure?.(uxSettings('enableFavoriteImportPanel', false));
        handle.update({ snapshot: { kind: 'collection' } } as any);
        expect(events).toEqual(['CF.dispose', 'CF.dispose', 'CF.dispose']);
    });

    it('开：update 正常；reconfigure 仍释放（懒重建）', () => {
        const handle = installerById('collectionFavorites').create(ctxStub, {} as any);
        handle.update({ snapshot: { kind: 'collection' } } as any);
        handle.reconfigure?.(uxSettings('enableFavoriteImportPanel', true));
        handle.update({ snapshot: { kind: 'collection' } } as any);
        expect(events).toEqual(['CF.update', 'CF.dispose', 'CF.update']);
    });
});

describe('installer 门控：右键后台开新标签（归一化 D8）', () => {
    beforeEach(() => { events.length = 0; });

    it('create：listEnhancement 缺键/缺失 → 传 true（!==false 语义）', () => {
        installerById('listClickBehavior').create(ctxStub, {} as any);
        expect(events[0]).toContain('"enableRightClickBackground":true');
        events.length = 0;
        installerById('listClickBehavior').create(ctxStub, { listEnhancement: {} } as any);
        expect(events[0]).toContain('"enableRightClickBackground":true');
    });

    it('create：显式 false 透传关', () => {
        installerById('listClickBehavior').create(ctxStub, { listEnhancement: { enableRightClickBackground: false } } as any);
        expect(events[0]).toContain('"enableRightClickBackground":false');
    });

    it('reconfigure：无键→true、false→false、true→true', () => {
        const handle = installerById('listClickBehavior').create(ctxStub, {} as any);
        events.length = 0;
        handle.reconfigure?.({} as any);
        expect(events[0]).toContain('"enableRightClickBackground":true');
        events.length = 0;
        handle.reconfigure?.({ listEnhancement: { enableRightClickBackground: false } } as any);
        expect(events[0]).toContain('"enableRightClickBackground":false');
    });
});
