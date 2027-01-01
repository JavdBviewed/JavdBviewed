/**
 * @file lineHealth.ts
 * @description 线路可用性探活：首选线路变成停放页/打不开时，按本站其它已启用线路依次试，能用就切过去
 * @module features/routeManagement
 *
 * 立约缘由：数据里已经只存「站点 + 站内路径」，但拼地址用的是当前首选线路。首选本身可能是
 * 已过期/停放的域名（例如 javdb575.com 已变成 GoDaddy 停放页），那样打开还是死页。
 * 这里在打开前做一次轻量探活：首选能用就直接用；不能用在同站已启用线路里找下一条并记为首选；
 * 全都不行就沿用原首选，不阻断打开。
 */
import { getRouteManager } from './index';
import { hostMatchesSite } from '../siteSupport/domain/siteHosts';
import { originOf, type SiteLineType } from '../../shared/siteLines';

/** 同一线路的探活结果缓存 10 分钟：避免每条新作品打开都发一次请求。 */
const PROBE_TTL_MS = 10 * 60 * 1000;
/** 单条线路探活最多等 3 秒，超时按不可用处理，不让打开动作一直卡住。 */
const PROBE_TIMEOUT_MS = 3000;

/**
 * 域名停放页的明确标记（GoDaddy / HugeDomains / Sedo 这几家常客），与云端扫描选线同一口径。
 * 只认明确的停放字样，不靠页面长短猜，避免把正常页面误判成失效线路。
 */
const PARKED_PAGE_MARKERS = [
    'godaddy.com',
    'domain is parked',
    'this domain is parked',
    'domain is for sale',
    'buy this domain',
    'parkingcrew',
    'sedoparking',
    'hugedomains',
    '已过期且免费停放',
    '该域名正在出售',
    '此域名正在出售',
];

/** 响应体是不是域名停放页。 */
export function looksParkedPageBody(html: string): boolean {
    const lower = String(html || '').toLowerCase();
    return PARKED_PAGE_MARKERS.some((marker) => lower.includes(marker));
}

interface ProbeCacheEntry {
    at: number;
    ok: boolean;
}

const probeCache = new Map<string, ProbeCacheEntry>();

/** 清掉探活缓存（用例用；生产不需要主动调用）。 */
export function clearLineHealthCache(): void {
    probeCache.clear();
}

/**
 * 探一条线路现在能不能用：请求 `<origin>/`，看是不是 2xx、不是停放页、最终还落在这一站。
 * 探活失败不抛异常，一律按「不可用」处理。
 */
export async function probeOriginUsable(siteId: SiteLineType, origin: string): Promise<boolean> {
    const cached = probeCache.get(origin);
    if (cached && Date.now() - cached.at < PROBE_TTL_MS) return cached.ok;

    let ok = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), PROBE_TIMEOUT_MS);
    try {
        const response = await fetch(`${origin}/`, {
            method: 'GET',
            credentials: 'omit',
            redirect: 'follow',
            cache: 'no-store',
            signal: controller?.signal,
        });
        if (response.ok) {
            const body = await response.text();
            const originHost = new URL(origin).hostname;
            let finalHost = originHost;
            try {
                finalHost = new URL(response.url || origin).hostname;
            } catch {
                finalHost = originHost;
            }
            // 重定向到站外域（比如被托管商接管）也按不可用处理
            const stayedOnSite = finalHost === originHost || hostMatchesSite(siteId, finalHost);
            ok = !looksParkedPageBody(body) && stayedOnSite;
        }
    } catch {
        ok = false;
    } finally {
        clearTimeout(timer);
    }
    probeCache.set(origin, { at: Date.now(), ok });
    return ok;
}

export interface UsableOrigin {
    /** 最终使用的线路 origin */
    origin: string;
    /** 是否因为原首选不可用而换了线路 */
    switched: boolean;
    /** 原来用的线路（换了才有） */
    from?: string;
    /** 换到的线路（换了才有） */
    to?: string;
}

/**
 * 取这一站现在真正能用的线路 origin：优先用当前首选；首选探活失败就在本站已启用线路
 * （主线路 + 已启用的备用线路）里依次找第一条能用的并写回首选；全都不行就用原首选。
 */
export async function ensureUsableSiteOrigin(siteId: SiteLineType): Promise<UsableOrigin> {
    const manager = getRouteManager();
    const currentRaw = await manager.getCurrentRoute(siteId);
    const current = originOf(currentRaw) || currentRaw;
    if (await probeOriginUsable(siteId, current)) {
        return { origin: current, switched: false };
    }

    let candidates: string[] = [];
    try {
        candidates = (await manager.getAllEnabledRoutes(siteId))
            .map((route) => originOf(route))
            .filter((value): value is string => Boolean(value));
    } catch {
        candidates = [];
    }

    for (const candidate of candidates) {
        if (candidate === current) continue;
        if (!await probeOriginUsable(siteId, candidate)) continue;
        try {
            await manager.setPreferredRoute(siteId, candidate);
        } catch {
            // 写回失败也照样用这条能用的线路打开，只是下次还会重新探活
        }
        return { origin: candidate, switched: true, from: current, to: candidate };
    }
    return { origin: current, switched: false };
}
