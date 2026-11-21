/**
 * @file siteCardActorPenetration.ts
 * @description 跨站列表卡「演员穿透」（WP-C 范围3）：为 MissAV 等非 JavDB 站点的列表/收藏/演员页卡片
 *              补显详情页解析出的女演员行。R1 纪律：本文件不写任何站点 DOM 选择器——
 *              详情文档一律交 SiteAdapter（经 registry）解析，演员身份取自适配器产出的 SiteEntityRef 命名空间。
 *              抓取/缓存/渲染复用 JavDB 遗留管线件（同 TTL、同 x-ap-actor-row 结构），互不干扰：
 *              缓存键带站点前缀（`missav:actresses/xxx`），JavDB 侧仍是裸番号键。
 * @module features/listEnhancement/actorPenetration
 */
import { ensureActorRowStyles } from '../ui/styleInjection';
import {
    normalizeCodeKey,
    readActorPenetrationCache,
    writeActorPenetrationFailure,
    writeActorPenetrationSuccess,
    type ActorPenetrationCacheValue,
} from './actorPenetrationCache';
import { renderActorRow } from './renderActorRow';
import type { DetailActor } from './parseDetailActors';
import type { SitePage } from '../../../features/siteSupport/domain/types';

/** 详情抓取的最小返回形态（与 JavDB 管线的 ActorPenetrationFetchResult 同构，便于测试桩注入）。 */
export interface SiteCardFetchResult {
    html: string;
    finalUrl: string;
    status?: number;
}

/** 只用到 registry 的解析入口；测试注入假 registry，真机由 installer 传 ctx.getCollectionRegistry。 */
export interface SiteCardPenetrationRegistry {
    parse(input: { url: string; document: Document; pageInstanceId: string }): SitePage;
}

export interface SiteCardActorPenetrationDeps {
    /** 当前内容脚本站点（'missav' / 'javbus' …）：既作缓存键前缀，也作开关位。 */
    siteId: string;
    pageInstanceId: string;
    /** 每次处理前求值：总开关 + 站点位（设置流可热更）。 */
    isEnabled: () => boolean;
    getRegistry: () => SiteCardPenetrationRegistry;
    /**
     * WP-2 演员类过滤：解析结果通报口。缓存命中与详情成功（含「解析成功但无女演员」空数组）各通知一次；
     * 失败位、在途与异常路径不通知——判定面把「未解析」视为不参与隐藏（宁漏藏不误藏）。
     */
    onActorsResolved?: (key: string, actors: DetailActor[]) => void;
    fetchDetail?: (url: string, signal: AbortSignal) => Promise<SiteCardFetchResult>;
    readCache?: (code: string) => Promise<{ status: 'hit'; value: ActorPenetrationCacheValue } | { status: 'failed' } | { status: 'miss' }>;
    writeSuccess?: (code: string, value: ActorPenetrationCacheValue) => void | Promise<void>;
    writeFailure?: (code: string) => void | Promise<void>;
    logger?: (message: string, error?: unknown) => void;
    timeoutMs?: number;
    maxConcurrency?: number;
}

export interface SiteCardActorPenetrationController {
    update(page: SitePage): void;
    /** 设置流开关翻转：丢弃在途与本轮去重集，下次更新重新决策。 */
    reset(): void;
    dispose(): void;
}

/**
 * 女演员命名空间过滤：MissAV 适配器把 女优 记为 `actresses/<slug>`、男优 记为 `actors/<slug>`
 * （见 adapters/missavDetail.ts 的 kinds 表），剔除 `actors/` 前缀即男优。
 * JavBus 侧经 resolveEntityRoute 只取 URL 第二段，演员 externalId 是**裸 star id**（`star/` 只出现在
 * URL 段、不进身份命名空间），站内亦无男优命名空间——因此对 JavBus 全量保留，无额外剔除规则。
 * 这是适配器身份口径，不是站点选择器。
 */
export function isFemaleEntityExternalId(externalId: string): boolean {
    return !/^actors\//i.test(externalId);
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_CONCURRENCY = 2;
/** 与 renderActorRow 的行容器类名保持一致的探测位（扩展自有类名，非站点选择器）。 */
const ROW_CONTAINER_SELECTOR = '.x-ap-actor-row-container';

interface PendingTarget {
    key: string;
    url: string;
    host: HTMLElement;
}

export function createSiteCardActorPenetration(deps: SiteCardActorPenetrationDeps): SiteCardActorPenetrationController {
    const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxConcurrency = Math.max(1, deps.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);
    const readCache = deps.readCache ?? (code => readActorPenetrationCache(code));
    const writeSuccess = deps.writeSuccess ?? ((code, value) => writeActorPenetrationSuccess(code, value));
    const writeFailure = deps.writeFailure ?? ((code) => writeActorPenetrationFailure(code));
    const log = deps.logger ?? ((message, error) => console.debug(`[siteCardActorPenetration:${deps.siteId}] ${message}`, error ?? ''));

    /** 本会话已尝试过的键（含 empty/失败），避免每次 DOM 变化都重发同一详情请求。 */
    const attempted = new Set<string>();
    const inFlight = new Set<string>();
    const queue: PendingTarget[] = [];
    let running = 0;
    let abortController: AbortController | null = null;

    ensureActorRowStyles();

    function fetchDetail(url: string, signal: AbortSignal): Promise<SiteCardFetchResult> {
        if (deps.fetchDetail) return deps.fetchDetail(url, signal);
        return (async () => {
            const response = await fetch(url, { credentials: 'include', signal });
            const html = await response.text();
            return { html, finalUrl: response.url || url, status: response.status };
        })();
    }

    /** 详情文档 → 适配器解析 → 女演员 DetailActor 列表；解析不成详情视为失败（CF 挑战壳/登录壳都落这里）。 */
    async function resolveActors(target: PendingTarget): Promise<{ ok: boolean; actors?: DetailActor[] }> {
        const result = await fetchDetail(target.url, abortController!.signal);
        if (!result.html) return { ok: false };
        if (result.status !== undefined && (result.status === 429 || result.status === 503)) return { ok: false };
        if (result.status !== undefined && (result.status < 200 || result.status >= 300)) return { ok: false };
        const parsed = new DOMParser().parseFromString(result.html, 'text/html');
        const page = deps.getRegistry().parse({ url: target.url, document: parsed, pageInstanceId: `${deps.pageInstanceId}:penetration` });
        if (page.snapshot.kind !== 'detail') return { ok: false };
        const field = page.snapshot.movies[0]?.actors;
        const entities = (field?.value ?? []).filter(entity => entity.ref.kind === 'actor' && isFemaleEntityExternalId(entity.ref.externalId));
        const actors: DetailActor[] = [];
        for (const entity of entities) {
            const name = entity.name?.trim();
            if (!name) continue;
            actors.push({ id: entity.ref.externalId, name, href: entity.url ?? null, gender: 'female' });
        }
        return { ok: true, actors };
    }

    function render(host: HTMLElement, actors: DetailActor[]): void {
        try {
            renderActorRow({ item: host, actors });
        } catch (error) {
            log('演员行渲染失败', error);
        }
    }

    async function drain(): Promise<void> {
        while (running < maxConcurrency && queue.length > 0) {
            const target = queue.shift();
            if (!target) break;
            if (inFlight.has(target.key) || !target.host.isConnected) continue;
            inFlight.add(target.key);
            running += 1;
            try {
                const outcome = await withTimeout(resolveActors(target), timeoutMs);
                if (!outcome.ok || !outcome.actors) {
                    attempted.add(target.key);
                    await writeFailure(target.key);
                    continue;
                }
                attempted.add(target.key);
                // 空数组也是「已解析」：先通报再短路，判定面据此可走「未识别」分支。
                deps.onActorsResolved?.(target.key, outcome.actors);
                if (outcome.actors.length === 0) continue; // 无女演员：保持卡片原状，不写失败位（下次进入仍不重发，靠 attempted）
                await writeSuccess(target.key, { actors: outcome.actors, hasMore: outcome.actors.length > 3, fetchedAt: Date.now() });
                if (target.host.isConnected) render(target.host, outcome.actors);
            } catch (error) {
                attempted.add(target.key);
                try {
                    await writeFailure(target.key);
                } catch (cacheError) {
                    log('失败位写入异常', cacheError);
                }
                log('详情穿透失败', error);
            } finally {
                inFlight.delete(target.key);
                running -= 1;
            }
        }
    }

    function enqueue(target: PendingTarget): void {
        queue.push(target);
        void drain();
    }

    return {
        update(page: SitePage) {
            if (!deps.isEnabled()) return;
            const snapshot = page.snapshot;
            if (snapshot.kind !== 'list' && snapshot.kind !== 'collection' && snapshot.kind !== 'actor') return;
            if (!abortController) abortController = new AbortController();
            page.bindings.movies.forEach((binding, index) => {
                const movie = snapshot.movies[index];
                if (!movie) return;
                const host = binding.root as unknown as HTMLElement | undefined;
                if (!host || typeof host.querySelector !== 'function') return;
                if (host.querySelector(ROW_CONTAINER_SELECTOR)) return;
                const key = normalizeCodeKey(`${deps.siteId}:${binding.ref.externalId}`);
                if (attempted.has(key) || inFlight.has(key)) return;
                void (async () => {
                    try {
                        const cached = await readCache(key);
                        if (cached.status === 'failed') {
                            attempted.add(key);
                            return;
                        }
                        if (cached.status === 'hit') {
                            attempted.add(key);
                            deps.onActorsResolved?.(key, cached.value.actors);
                            if (cached.value.actors.length > 0 && host.isConnected) render(host, cached.value.actors);
                            return;
                        }
                    } catch (error) {
                        log('缓存读取失败', error);
                    }
                    if (attempted.has(key) || inFlight.has(key) || !host.isConnected) return;
                    enqueue({ key, url: movie.url, host });
                })();
            });
        },
        reset() {
            abortController?.abort();
            abortController = null;
            attempted.clear();
            queue.length = 0;
        },
        dispose() {
            abortController?.abort();
            abortController = null;
            attempted.clear();
            inFlight.clear();
            queue.length = 0;
        },
    };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('穿透超时')), ms); })]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}
