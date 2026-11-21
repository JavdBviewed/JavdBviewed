/**
 * @file movieCardActorFilter.ts
 * @description WP-2 跨站列表卡演员类过滤数据层：卡上演员来自演员穿透解析结果（noteActors 通报，
 *              键与穿透缓存同形 normalizeCodeKey(`${siteId}:${externalId}`)）；判定完全复用 JavDB
 *              纯引擎 decideActorHiding，四开关语义与数据口径对齐遗留管线：
 *              演员库=DB:ACTORS_QUERY sharedIndex 快照（姓名匹配，javdb id 与 star id 命名空间
 *              天然不相交，杜绝跨站串号）；订阅=SOURCE_SUBSCRIPTION:LIST 同站点 externalId 位集合。
 *              未解析（失败位/在途/无缓存）卡不参与演员隐藏——宁漏藏不误藏；
 *              四开关与穿透站点位均默认关闭，未开启行为零变化。
 * @module features/workMetadata/content
 */
import { dbActorsQueryIndex } from '../../../dashboard/dbClient';
import { sendRuntimeMessage } from '../../../platform/browser/runtimeMessages';
import { buildActorIndex } from '../../listEnhancement/application/actorWatermark';
import { decideActorHiding, type ActorHidingReason } from '../../listEnhancement/application/actorHiding';
import { isSiteCardActorPenetrationEnabled, type ListEnhancementConfig } from '../../listEnhancement/domain/config';
import { normalizeCodeKey } from '../../listEnhancement/actorPenetration/actorPenetrationCache';
import type { DetailActor } from '../../listEnhancement/actorPenetration/parseDetailActors';
import type { ActorIndexRecord } from '../../../types';
import type { SiteMovieRef } from '../../../shared/protocols/siteMovie';

const DATA_TTL_MS = 5 * 60 * 1000;
const LIST_PAGE_GUARD = 20;
const REASON_LABELS: Record<ActorHidingReason, string> = {
    ACTOR_BLACKLIST: '演员黑名单',
    ACTOR_NOT_FAVORITED: '演员未收藏',
    ACTOR_UNRECOGNIZED: '演员未识别',
    ACTOR_SUBSCRIBED: '演员已订阅',
};

export interface MovieCardActorFilterDeps {
    siteId: string;
    loadIndex?: () => Promise<ActorIndexRecord[]>;
    loadSubscribed?: (siteId: string) => Promise<Set<string>>;
}

export interface MovieCardActorFilter {
    /** 穿透解析通报：同一结果去重（指纹比对），避免 reflow 反复触发复核。 */
    noteActors(key: string, actors: DetailActor[]): void;
    /** 四开关任一开启且本站穿透获准（判定前提，与穿透 isEnabled 三重门一致）。 */
    hasActive(config: ListEnhancementConfig | undefined): boolean;
    /** 同步判定隐藏原因（空数组=不隐藏）；数据未就绪时异步预载并经 onChange 复核。 */
    reasons(ref: SiteMovieRef, config: ListEnhancementConfig | undefined): string[];
    onChange(listener: () => void): () => void;
    /** 页面销毁/穿透站点位翻转关闭时清空解析记录与共享数据。 */
    reset(): void;
}

interface ActorFilterData {
    index: Map<string, ActorIndexRecord>;
    indexSize: number;
    subscribed: Set<string>;
    loadedAt: number;
}

/** 同站订阅外键集合：仅 enabled=true 的演员条目；分页游标防失控。 */
async function readSourceSubscribedActors(siteId: string): Promise<Set<string>> {
    const ids = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < LIST_PAGE_GUARD; page += 1) {
        const response = await sendRuntimeMessage<{ success: boolean; subscriptions?: Array<{ ref: { siteId: string; kind: string; externalId: string }; enabled: boolean }>; next?: string }>(
            { type: 'SOURCE_SUBSCRIPTION:LIST', ...(after ? { after } : {}) },
        );
        if (!response || response.success !== true) throw new Error('订阅数据读取失败');
        for (const subscription of response.subscriptions ?? []) {
            if (subscription.enabled === true && subscription.ref.siteId === siteId && subscription.ref.kind === 'actor') ids.add(subscription.ref.externalId);
        }
        if (!response.next) return ids;
        after = response.next;
    }
    return ids;
}

export function createMovieCardActorFilter(deps: MovieCardActorFilterDeps): MovieCardActorFilter {
    const siteId = deps.siteId;
    const loadIndex = deps.loadIndex ?? (async () => (await dbActorsQueryIndex()).items);
    const loadSubscribed = deps.loadSubscribed ?? ((target: string) => readSourceSubscribedActors(target));
    const resolved = new Map<string, DetailActor[]>();
    const fingerprints = new Map<string, string>();
    const listeners = new Set<() => void>();
    let data: ActorFilterData | null = null;
    let loading: Promise<void> | null = null;

    function notify(): void {
        for (const listener of [...listeners]) listener();
    }

    function ensureData(): void {
        if (data && Date.now() - data.loadedAt < DATA_TTL_MS) return;
        if (loading) return;
        loading = (async () => {
            try {
                const [records, subscribed] = await Promise.all([loadIndex(), loadSubscribed(siteId)]);
                data = { index: buildActorIndex(records), indexSize: records.length, subscribed, loadedAt: Date.now() };
                notify();
            } catch {
                data = null; // 失败保持空态：下一次判定再触发预载重试。
            } finally {
                loading = null;
            }
        })();
    }

    const api: MovieCardActorFilter = {
        noteActors(key, actors) {
            const normalized = normalizeCodeKey(key);
            const fingerprint = actors.map(actor => `${actor.id ?? ''}|${actor.name}`).join(';');
            if (fingerprints.get(normalized) === fingerprint) return;
            fingerprints.set(normalized, fingerprint);
            resolved.set(normalized, [...actors]);
            notify();
        },
        hasActive(config) {
            if (!config) return false;
            const anySwitch = config.hideBlacklistedActorsInList === true
                || config.hideNonFavoritedActorsInList === true
                || config.hideUnrecognizedActorsInList === true
                || config.hideSubscribedActorsInList === true;
            return anySwitch && isSiteCardActorPenetrationEnabled(config, siteId);
        },
        reasons(ref, config) {
            if (ref.kind !== 'movie' || !api.hasActive(config)) return [];
            const actors = resolved.get(normalizeCodeKey(`${siteId}:${ref.externalId}`));
            if (!actors) return [];
            if (!data) {
                ensureData();
                return [];
            }
            const matched: ActorIndexRecord[] = [];
            for (const actor of actors) {
                const record = data.index.get((actor.name || '').trim().toLowerCase());
                if (record && !matched.includes(record)) matched.push(record);
            }
            const decision = decideActorHiding({
                hideByBlacklist: config!.hideBlacklistedActorsInList === true,
                hideByNonFavorited: config!.hideNonFavoritedActorsInList === true,
                hideUnrecognized: config!.hideUnrecognizedActorsInList === true,
                hideBySubscribed: config!.hideSubscribedActorsInList === true,
                subscribedActorIds: data.subscribed,
                domActorIds: new Set(actors.map(actor => actor.id).filter((id): id is string => typeof id === 'string' && id.length > 0)),
                actors: matched,
                actorIndexSize: data.indexSize,
            });
            return decision.reason ? [REASON_LABELS[decision.reason]] : [];
        },
        onChange(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        reset() {
            resolved.clear();
            fingerprints.clear();
            data = null;
            loading = null;
        },
    };
    return api;
}

/** 内容脚本单页限定单站点：按 siteId 记忆模块级单例（subscribedActorIdsSource 同型先例）。 */
let singleton: { siteId: string; filter: MovieCardActorFilter } | undefined;
export function getMovieCardActorFilter(siteId: string): MovieCardActorFilter {
    if (!singleton || singleton.siteId !== siteId) singleton = { siteId, filter: createMovieCardActorFilter({ siteId }) };
    return singleton.filter;
}
