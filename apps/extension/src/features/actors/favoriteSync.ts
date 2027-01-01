/**
 * @file favoriteSync.ts
 * @description 演员收藏「进页同步源站」：用户在扩展里收藏演员后，进入该演员的源站页面时
 *   把源站收藏状态单向补齐——扩展已收藏 ∧ 源站未收藏 → 触发源站收藏；
 *   扩展未收藏、双收藏、门控关 → 一律不动；不后台改、不进页不触发。
 *   两站机制差异收在本模块：
 *   - JavBus（/star/<id>）：原生收藏控件为 `.info .mypointer[value]`（登录态才渲染，
 *     见 workMetadata/nativeWriteCapability 实勘）→ 在位时 click() 交给站点自家处理器；
 *     控件缺位但页面有 `input#token` 时按站点机制 POST
 *     `/ajax/addfavorite.php?code=&token=&floor=`（floor 随机 1–1000 防缓存，
 *     与 nativeFavoriteWrite 同契约）。源站收藏态 = 控件在位且文本/标题含「已收藏」；
 *     控件缺位 → null（无法判定，仅在存在可写手段时仍触发，见下）。
 *   - JavDB（/actors/<id>）：复用 actorSiteCollect——源站收藏态 = 双锚点
 *     `#button-collect-actor` / `#button-uncollect-actor` 可见性（readSiteCollectedState）；
 *     触发 = collectActorOnSite（POST `/actors/<id>/collect` + 翻转观察 + manual 兜底，永不抛错）。
 *   源站态判定口径：仅 true（已收藏）短路不动；false 或 null（控件缺位）只要存在可写手段
 *   （JavBus 令牌在位 / JavDB collect 端点可达）仍触发补齐——登录态演员页控件形态可能
 *   与详情页不同，控件缺位不等于源站未收藏，但补齐方向是加收藏，重复加由站点自身限流兜底。
 *   每页一次：document.documentElement 上 dataset 标记（data-x-actor-favorite-sync），
 *   触发后不轮询确认，源站态下次进页再校验。
 *   门控：全局演员页增强门 ∧ actorEnhancement.enableActionButtons（与演员操作按钮同源），
 *   每次调用求值（设置流热更即时生效）。
 * @module features/actors
 */
import { collectActorOnSite, readSiteCollectedState } from '../actorEnhancement/actorSiteCollect';

/** 支持进页同步的站点：JavBus 与 JavDB 两种演员页形态。 */
export type ActorFavoriteSyncSiteId = 'javbus' | 'javdb';

/** 触发方式：native-click=点击站点原生控件；site-post=发出站点收藏请求。 */
export type ActorFavoriteSyncVia = 'native-click' | 'site-post';

/** 同步结果：triggered=是否触发源站收藏；未触发时 reason 说明原因（留痕与测试断言用）。 */
export type ActorFavoriteSyncOutcome =
    | { triggered: true; via: ActorFavoriteSyncVia }
    | {
        triggered: false;
        reason:
            | 'gate-off'
            | 'not-actor-page'
            | 'already-synced'
            | 'ext-not-favorited'
            | 'site-favorited'
            | 'trigger-none'
            | 'sync-error';
    };

export interface ActorFavoriteSyncDeps {
    siteId: ActorFavoriteSyncSiteId;
    /** 门控求值（设置流热更）：全局演员页增强门 ∧ enableActionButtons。 */
    isEnabled: () => boolean;
    /** 扩展库演员收藏标记；markKey 由 actorFavoriteMarkKey 生成（JavBus 带站点前缀）。 */
    getFavoriteMark: (markKey: string) => Promise<boolean>;
    /** 页面地址；缺省取 window.location.href。 */
    href?: string;
    /** 文档；缺省取 document（jsdom 测试可注入）。 */
    doc?: Document;
    /** 请求实现（JavBus 令牌 POST 与 JavDB collect 共用；测试注入桩）。 */
    fetchImpl?: typeof fetch;
    /** collect 翻转观察窗口（ms）；缺省走 actorSiteCollect 的 6s，测试可压短。 */
    flipWatchMs?: number;
    /** collect 观察步长睡眠；缺省走 setTimeout，测试可注入立即返回。 */
    sleepImpl?: (ms: number) => Promise<void>;
}

/** 页级幂等标记属性名（dataset 形态，写在 document.documentElement 上）。 */
export const ACTOR_FAVORITE_SYNC_ATTR = 'data-x-actor-favorite-sync';

/** JavBus 原生收藏控件（登录态才渲染）：.info 下带非空 value 的 mypointer。 */
const JAVBUS_NATIVE_SELECTOR = '.info .mypointer[value]';
/** JavBus 每页 CSRF 令牌输入框（详情页匿名也在；演员页匿名缺位）。 */
const JAVBUS_TOKEN_SELECTOR = 'input#token';

/** 收藏标记键：JavBus 带站点前缀（javbus:<starId>，与 actorPageActionsNamespacedId 同约定）；JavDB 裸 id。 */
export function actorFavoriteMarkKey(siteId: ActorFavoriteSyncSiteId, actorId: string): string {
    return siteId === 'javbus' ? `javbus:${actorId}` : actorId;
}

/** 解析演员页主体 id：JavBus /star/<id>、JavDB /actors/<id>；非演员页返回 null。 */
export function parseActorFavoriteSubject(href: string, siteId: ActorFavoriteSyncSiteId): string | null {
    try {
        const url = new URL(href);
        const prefix = siteId === 'javbus' ? '/star/' : '/actors/';
        if (!url.pathname.startsWith(prefix)) return null;
        const id = url.pathname.slice(prefix.length).split('/')[0];
        return id.length > 0 ? id : null;
    } catch {
        return null;
    }
}

/** JavBus 源站收藏态：控件在位 → 文本/标题含「已收藏」即已收藏；缺位 → null。 */
function readJavbusSiteState(doc: Document): boolean | null {
    const anchor = doc.querySelector<HTMLElement>('.mypointer[value]');
    const value = anchor?.getAttribute('value')?.trim() ?? '';
    if (!anchor || !value) return null;
    const label = `${anchor.textContent ?? ''}${anchor.getAttribute('title') ?? ''}`;
    return label.includes('已收藏');
}

/** 读源站收藏态：true=已收藏；false=未收藏；null=控件缺位无法判定。 */
export function readActorSiteFavoriteState(siteId: ActorFavoriteSyncSiteId, doc: Document): boolean | null {
    if (siteId === 'javdb') return readSiteCollectedState(doc);
    return readJavbusSiteState(doc);
}

/**
 * 触发源站收藏（best-effort，永不抛错）：
 * - JavDB：collectActorOnSite（POST /actors/<id>/collect），ok 即视为已发出；
 * - JavBus：原生控件在位 → click()（站点自家处理器接手发请求）；
 *   控件缺位但令牌在位 → POST /ajax/addfavorite.php（fire-and-forget）；
 *   两者皆无 → null（无可写手段）。
 */
async function triggerSiteFavorite(
    siteId: ActorFavoriteSyncSiteId,
    actorId: string,
    deps: ActorFavoriteSyncDeps,
    doc: Document,
): Promise<ActorFavoriteSyncVia | null> {
    if (siteId === 'javdb') {
        const result = await collectActorOnSite(actorId, doc.location.origin, {
            fetchImpl: deps.fetchImpl,
            doc,
            flipWatchMs: deps.flipWatchMs,
            sleepImpl: deps.sleepImpl,
        });
        return result.ok ? 'site-post' : null;
    }
    const native = doc.querySelector<HTMLElement>(JAVBUS_NATIVE_SELECTOR);
    const nativeValue = native?.getAttribute('value')?.trim() ?? '';
    if (native && nativeValue) {
        native.click();
        return 'native-click';
    }
    const token = doc.querySelector<HTMLInputElement>(JAVBUS_TOKEN_SELECTOR)?.value?.trim() ?? '';
    const origin = doc.location.origin;
    if (!token || !origin) return null;
    const floor = 1 + Math.floor(Math.random() * 1000);
    const url = `${origin.replace(/\/+$/, '')}/ajax/addfavorite.php?code=${encodeURIComponent(actorId)}&token=${encodeURIComponent(token)}&floor=${floor}`;
    try {
        void (deps.fetchImpl ?? globalThis.fetch)(url, {
            method: 'POST',
            credentials: 'include',
            redirect: 'follow',
        }).catch(() => undefined);
    } catch {
        return null;
    }
    return 'site-post';
}

/**
 * 进页同步入口（每页一次，永不抛错）：
 * 门控 → 演员页解析 → 页级幂等标记 → 扩展收藏标记 → 源站收藏态 → 触发源站收藏。
 * 幂等标记在求值扩展标记前落位：同页二次调用（含异步并发）直接 already-synced。
 */
export async function syncActorFavoriteOnPage(deps: ActorFavoriteSyncDeps): Promise<ActorFavoriteSyncOutcome> {
    const doc = deps.doc ?? (typeof document !== 'undefined' ? document : undefined);
    if (!doc) return { triggered: false, reason: 'sync-error' };
    const href = deps.href ?? (typeof window !== 'undefined' ? window.location.href : '');
    try {
        if (!deps.isEnabled()) return { triggered: false, reason: 'gate-off' };
        const actorId = parseActorFavoriteSubject(href, deps.siteId);
        if (!actorId) return { triggered: false, reason: 'not-actor-page' };
        const root = doc.documentElement;
        if (root.getAttribute(ACTOR_FAVORITE_SYNC_ATTR) !== null) return { triggered: false, reason: 'already-synced' };
        root.setAttribute(ACTOR_FAVORITE_SYNC_ATTR, '1');
        const markKey = actorFavoriteMarkKey(deps.siteId, actorId);
        const extMark = await deps.getFavoriteMark(markKey);
        if (!extMark) return { triggered: false, reason: 'ext-not-favorited' };
        if (readActorSiteFavoriteState(deps.siteId, doc) === true) return { triggered: false, reason: 'site-favorited' };
        const via = await triggerSiteFavorite(deps.siteId, actorId, deps, doc);
        if (!via) return { triggered: false, reason: 'trigger-none' };
        return { triggered: true, via };
    } catch (error) {
        console.warn('[ActorFavoriteSync] 同步异常（best-effort，不抛错）:', error);
        return { triggered: false, reason: 'sync-error' };
    }
}