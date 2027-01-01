/**
 * 线路管理器
 * 负责管理和获取 JavDB/JavBus 的可用线路
 * 支持从远程 GitHub 仓库自动更新线路配置
 */

import { getRepoRawUrl } from '../../shared/repoIdentity';
import type { ExtensionSettings } from '../../types';
import { buildServerApiUrl, verifyJsonChecksum } from '../../platform/network/serverEndpointResolver';
import { createDefaultRouteSettings } from './defaultRoutes';
import { reconcileBackgroundJavdbRoute } from '../../shared/javdbRouteSync';
import { SITE_LINE_TYPES, SITE_LINE_TYPE_META, originOf, type SiteLineType, type SiteRouteBlock } from '../../shared/siteLines';
import { resolveSiteIdByUrl } from '../siteSupport/domain/siteHosts';
import type { RouteSettings } from './defaultRoutes';

/** 线路服务类型 = 站点类型（shared/siteLines 单一事实源，可扩展） */
export type ServiceType = SiteLineType;

const DEFAULT_ROUTES = createDefaultRouteSettings();

/**
 * 远程线路配置接口
 */
interface RemoteRoutesConfig {
    version: string;
    lastUpdated: string;
    updateInterval: number;
    remoteUrl: string;
    /**
     * 按站点线路表组织的远程线路：有哪几站就收哪几站的条目，不再只写两站。
     * 用 Partial 形状是因为老的服务端配置与仓库里的 routes.json 里没有 missav 这一格——
     * 缺格表示「这一站远程没给」，合并时原样保留用户配置，不能当空表覆盖上去。
     */
    services: Partial<Record<ServiceType, RemoteRouteService>>;
}

/** 单站远程线路条目。 */
export interface RemoteRouteService {
    name: string;
    primary: string;
    alternatives: Array<{
        url: string;
        region: string;
        status: string;
        addedAt: string;
        description: string;
    }>;
}

/**
 * 单站差异钩子：站点线路表按通用规则处理，个别站要不一样的做法就在这里挂一个函数。
 * 目前没有任何一站需要挂钩子（javdb 的并发写保护在 mutateRoutes 里，属于落盘环节的差异）。
 */
const REMOTE_ROUTE_HOOKS: Partial<Record<ServiceType, (service: RemoteRouteService) => RemoteRouteService>> = {};

/**
 * 这一站的兜底主线路：默认线路表里有这一站就用它的 primary，
 * 没有就退回站点线路表登记的默认主线路（新增站点只在 siteLines 登记一次也能拿到值）。
 */
function routeFallbackPrimary(siteType: SiteLineType): string {
    const fallback = (DEFAULT_ROUTES as Record<string, SiteRouteBlock | undefined>)[siteType]?.primary;
    return typeof fallback === 'string' && fallback ? fallback : SITE_LINE_TYPE_META[siteType].defaultPrimary;
}

interface ServerRemoteConfig {
    schemaVersion: 1;
    updatedAt: string;
    routes: Record<string, {
        primary: string;
        alternatives: Array<{
            url: string;
            status: 'active' | 'degraded' | 'disabled' | string;
            description?: string;
        }>;
    }>;
    updatePolicy?: {
        latestVersion?: string;
        minimumVersion?: string;
        releaseUrl?: string;
    };
    featureFlags?: Record<string, boolean>;
    checksum?: string;
}

type ServerRemoteConfigFetchResult =
    | { status: 'ok'; config: ServerRemoteConfig }
    | { status: 'unavailable' }
    | { status: 'rejected' };

type ServerRemoteConfigParseResult =
    | { status: 'ok'; config: ServerRemoteConfig }
    | { status: 'invalid' };

type NavigatorWithUserAgentData = Navigator & {
    userAgentData?: {
        platform?: string;
    };
};

/**
 * 线路更新状态
 */
interface RoutesUpdateStatus {
    lastCheckTime: number;
    lastUpdateTime: number;
    currentVersion: string;
    remoteVersion?: string;
}

interface RouteAlternative {
    url: string;
    enabled: boolean;
    description?: string;
    addedAt?: number;
}

/** 存过的备用线路可能带用户手写的适配旗标。 */
interface StoredRouteAlternative extends RouteAlternative {
    adapted?: boolean;
}

/**
 * 单个站点线路段：存储里的数据不可信，读出来先归一成这个形状。
 * `primary` 一定是字符串（缺格或脏值回落到默认线路），`alternatives` 一定是数组。
 */
interface RouteBlock {
    primary: string;
    preferredUrl?: string;
    primaryAdapted?: unknown;
    updatedAt?: number;
    alternatives: StoredRouteAlternative[];
    [key: string]: unknown;
}

/**
 * 读某一站当前配置线路：存储数据不可信，缺段（老配置里没有 missav 这一格）
 * 或 alternatives 不是数组都按空表兜住，不让合并流程抛异常。
 * 缺段回落到默认线路表，与读路径（getCurrentRoute / getAllEnabledRoutes）同一口径。
 */
function currentRouteBlock(routes: unknown, siteType: SiteLineType): RouteBlock {
    const stored = (routes as Record<string, unknown> | undefined)?.[siteType];
    const source = (stored && typeof stored === 'object'
        ? stored
        : (DEFAULT_ROUTES as Record<string, unknown> | undefined)?.[siteType]) as Record<string, unknown> | undefined;
    const primary = typeof source?.primary === 'string' && source.primary ? source.primary : routeFallbackPrimary(siteType);
    const block = {
        ...(source ?? {}),
        primary,
        alternatives: Array.isArray(source?.alternatives) ? source.alternatives as StoredRouteAlternative[] : [],
    } as RouteBlock;
    // 适配旗标只认布尔值：脏值当「未显式设置」丢掉，与站点注册侧（siteLines）的读法一致
    if ('primaryAdapted' in block && typeof block.primaryAdapted !== 'boolean') delete block.primaryAdapted;
    return block;
}

/**
 * 单站线路合并：远程线路 + 用户自定义线路。
 * 同 URL 的条目保留用户对适配的覆盖与 addedAt；远程没列的条目原样留下；
 * 站点段上其它字段（preferredUrl / updatedAt 等）随展开保留，不被合并流程改写。
 */
function mergeSiteRoute(current: RouteBlock, remote: RemoteRouteService): RouteBlock {
    const currentAlternatives = current.alternatives as StoredRouteAlternative[];
    const customRoutes = currentAlternatives.filter((alt) =>
        !remote.alternatives.some((entry) => entry.url === alt.url)
    );

    return {
        ...current,
        primary: remote.primary,
        alternatives: [
            ...remote.alternatives.map((entry) => {
                const existing = currentAlternatives.find((alt) => alt.url === entry.url);
                return {
                    url: entry.url,
                    enabled: true,
                    ...(typeof existing?.adapted === 'boolean' ? { adapted: existing.adapted } : {}),
                    description: entry.description,
                    addedAt: existing?.addedAt ?? (Date.parse(entry.addedAt) || Date.now()),
                };
            }),
            ...customRoutes,
        ],
    };
}

/**
 * 线路管理器类
 */
export class RouteManager {
    private static instance: RouteManager;
    private cache: Map<ServiceType, string> = new Map();
    private cacheExpiry: Map<ServiceType, number> = new Map();
    private readonly CACHE_TTL = 5 * 60 * 1000; // 5分钟缓存
    // routes 字段的串行写链：保证本进程内的线路写按序执行，配合写前重读避免抹掉其他 feature 的并发写
    private settingsWriteChain: Promise<void> = Promise.resolve();

    private constructor() {}

    /**
     * 获取单例实例
     */
    static getInstance(): RouteManager {
        if (!this.instance) {
            this.instance = new RouteManager();
        }
        return this.instance;
    }

    /**
     * 获取指定服务的当前可用域名
     * @param service 服务类型 ('javdb' | 'javbus')
     * @returns 完整的 URL（如 https://javdb.com）
     */
    async getCurrentRoute(service: ServiceType): Promise<string> {
        // 检查缓存
        const cached = this.cache.get(service);
        const expiry = this.cacheExpiry.get(service);

        if (cached && expiry && Date.now() < expiry) {
            return cached;
        }

        // 从存储获取配置
        const settings = await this.getSettings();
        const routes = settings.routes || DEFAULT_ROUTES;
        // 站点段可能整段缺失（老配置里没有 missav 这一格）：按默认线路表归一，不炸读路径
        const serviceRoutes = currentRouteBlock(routes, service);

        // 优先使用用户设置的首选线路
        let currentRoute = serviceRoutes.preferredUrl || serviceRoutes.primary;

        // 验证首选线路是否有效（是否在主线路或备用线路中）
        const allRoutes = [
            serviceRoutes.primary,
            ...serviceRoutes.alternatives.filter((alt) => alt.enabled && typeof alt.url === 'string').map((alt) => alt.url)
        ];

        if (!allRoutes.includes(currentRoute)) {
            // 如果首选线路无效，回退到主线路
            currentRoute = serviceRoutes.primary;
        }

        // 更新缓存
        this.cache.set(service, currentRoute);
        this.cacheExpiry.set(service, Date.now() + this.CACHE_TTL);

        return currentRoute;
    }

    /**
     * 获取指定服务的所有启用的线路
     * @param service 服务类型
     * @returns 线路 URL 数组
     */
    async getAllEnabledRoutes(service: ServiceType): Promise<string[]> {
        const settings = await this.getSettings();
        const routes = settings.routes || DEFAULT_ROUTES;
        const serviceRoutes = currentRouteBlock(routes, service);
        const enabledRoutes = [serviceRoutes.primary];

        // 添加所有启用的备用线路
        serviceRoutes.alternatives
            .filter((alt) => alt.enabled && typeof alt.url === 'string')
            .forEach((alt) => enabledRoutes.push(alt.url));

        return enabledRoutes;
    }

    /**
     * 构建完整的 URL
     * @param service 服务类型
     * @param path 路径（如 /users/watched_videos）
     * @returns 完整的 URL
     */
    async buildUrl(service: ServiceType, path: string): Promise<string> {
        const baseUrl = await this.getCurrentRoute(service);

        // 确保路径以 / 开头
        const normalizedPath = path.startsWith('/') ? path : `/${path}`;

        return `${baseUrl}${normalizedPath}`;
    }

    /**
     * 替换 URL 中的域名为当前可用线路
     * @param url 原始 URL
     * @param service 服务类型
     * @returns 替换后的 URL
     */
    async replaceUrlDomain(url: string, service: ServiceType): Promise<string> {
        try {
            const urlObj = new URL(url);
            const currentRoute = await this.getCurrentRoute(service);
            const currentRouteObj = new URL(currentRoute);

            urlObj.protocol = currentRouteObj.protocol;
            urlObj.host = currentRouteObj.host;

            return urlObj.toString();
        } catch (error) {
            console.error('[RouteManager] 替换 URL 域名失败:', error);
            return url;
        }
    }

    /**
     * 追加一条「自动发现」的线路（scout 零发版域名适配用）。
     *
     * 规矩：
     * - 只能从这里进——settings.routes 的唯一写入口是本类的串行写链（写前重读 + 字段级落盘），
     *   外面再开一条整块写会把别的 feature 在中间完成的写抹掉；
     * - **追加在末尾、不改 primary、不动用户既有线路的顺序**；也不改 preferredUrl；
     * - 已经是线路（主线路或任意备用线路）或写法非法时原样返回 false，不制造重复项。
     *
     * @returns 是否真的追加了一条（false = 已存在/非法，调用方按「无需处理」继续）
     */
    async appendDiscoveredLine(
        service: ServiceType,
        line: { url: string; description?: string },
    ): Promise<boolean> {
        const origin = originOf(line?.url);
        if (!origin) return false;
        let appended = false;
        await this.mutateRoutes((currentRoutes) => {
            const block = currentRouteBlock(currentRoutes, service);
            const alreadyListed = originOf(block.primary) === origin
                || block.alternatives.some((alt) => originOf(alt?.url) === origin);
            if (alreadyListed) return currentRoutes;
            appended = true;
            const nextBlock: RouteBlock = {
                ...block,
                alternatives: [
                    ...block.alternatives,
                    {
                        url: origin,
                        enabled: true,
                        adapted: true,
                        description: line?.description || '自动发现线路',
                        addedAt: Date.now(),
                    },
                ],
            };
            return { ...currentRoutes, [service]: nextBlock } as RouteSettings;
        });
        if (appended) this.clearCache(service);
        return appended;
    }

    /**
     * 把这一站的首选线路换成给定地址（打开时发现首选打不开后的兜底切换）。
     *
     * 规矩与 appendDiscoveredLine 相同：只走本类串行写链；只接受这一站主线路或已启用备用线路里
     * 出现过的地址（origin 比对），外部地址一律不写；不改主线路与备用线路列表。
     *
     * @returns 是否真的写了（false = 不在可用线路里 / 已经是这条 / 写入失败）
     */
    async setPreferredRoute(service: ServiceType, url: string): Promise<boolean> {
        const origin = originOf(url);
        if (!origin) return false;
        let changed = false;
        await this.mutateRoutes((currentRoutes) => {
            const block = currentRouteBlock(currentRoutes, service);
            const listed = [block.primary, ...block.alternatives
                .filter((alt) => alt.enabled && typeof alt.url === 'string')
                .map((alt) => alt.url as string)]
                .find((candidate) => originOf(candidate) === origin);
            if (!listed) return currentRoutes;
            if (originOf(block.preferredUrl) === origin) return currentRoutes;
            changed = true;
            const nextBlock: RouteBlock = { ...block, preferredUrl: listed };
            return { ...currentRoutes, [service]: nextBlock } as RouteSettings;
        });
        if (changed) this.clearCache(service);
        return changed;
    }

    /**
     * 清除缓存
     */
    clearCache(service?: ServiceType): void {
        if (service) {
            this.cache.delete(service);
            this.cacheExpiry.delete(service);
        } else {
            this.cache.clear();
            this.cacheExpiry.clear();
        }
    }

    /**
     * 从远程 GitHub 仓库检查并更新线路配置
     * @param force 是否强制更新（忽略更新间隔）
     * @returns 是否成功更新
     */
    async checkAndUpdateRoutes(force: boolean = false): Promise<boolean> {
        try {
            const REMOTE_URL = getRepoRawUrl('public/routes.json');
            const UPDATE_INTERVAL = 24 * 60 * 60 * 1000; // 24小时

            // 获取更新状态
            const updateStatus = await this.getUpdateStatus();

            // 检查是否需要更新
            if (!force && updateStatus.lastCheckTime) {
                const timeSinceLastCheck = Date.now() - updateStatus.lastCheckTime;
                if (timeSinceLastCheck < UPDATE_INTERVAL) {
                    console.debug('[RouteManager] 距离上次检查不足24小时，跳过更新');
                    return false;
                }
            }

            // 更新检查时间
            await this.saveUpdateStatus({
                ...updateStatus,
                lastCheckTime: Date.now()
            });

            const serverConfigResult = await this.fetchServerRemoteConfig();
            if (serverConfigResult.status === 'ok') {
                const remoteConfig = this.convertServerConfigToRoutesConfig(serverConfigResult.config);
                if (updateStatus.currentVersion === remoteConfig.version) {
                    console.debug('[RouteManager] 已是最新版本:', remoteConfig.version);
                    return false;
                }

                console.info('[RouteManager] 发现服务端线路配置:', remoteConfig.version, '当前版本:', updateStatus.currentVersion);
                await this.mergeRemoteRoutes(remoteConfig);
                await this.saveUpdateStatus({
                    lastCheckTime: Date.now(),
                    lastUpdateTime: Date.now(),
                    currentVersion: remoteConfig.version,
                    remoteVersion: remoteConfig.version
                });
                this.clearCache();
                console.info('[RouteManager] 线路配置已从服务端更新到版本:', remoteConfig.version);
                return true;
            }

            if (serverConfigResult.status === 'rejected') {
                return false;
            }

            // 获取远程配置
            console.info('[RouteManager] 正在从 GitHub 获取最新线路配置...');
            const response = await fetch(REMOTE_URL, {
                cache: 'no-cache',
                headers: {
                    'Accept': 'application/json'
                }
            });

            if (!response.ok) {
                console.warn('[RouteManager] 获取远程配置失败:', response.status);
                return false;
            }

            const remoteConfig: RemoteRoutesConfig = await response.json();

            // 检查版本
            if (updateStatus.currentVersion === remoteConfig.version) {
                console.debug('[RouteManager] 已是最新版本:', remoteConfig.version);
                return false;
            }

            console.info('[RouteManager] 发现新版本:', remoteConfig.version, '当前版本:', updateStatus.currentVersion);

            // 合并远程配置到用户设置
            await this.mergeRemoteRoutes(remoteConfig);

            // 更新状态
            await this.saveUpdateStatus({
                lastCheckTime: Date.now(),
                lastUpdateTime: Date.now(),
                currentVersion: remoteConfig.version,
                remoteVersion: remoteConfig.version
            });

            // 清除缓存
            this.clearCache();

            console.info('[RouteManager] 线路配置已更新到版本:', remoteConfig.version);
            return true;

        } catch (error) {
            console.error('[RouteManager] 更新线路配置失败:', error);
            return false;
        }
    }

    private async fetchServerRemoteConfig(): Promise<ServerRemoteConfigFetchResult> {
        try {
            const url = await this.buildServerConfigUrl();
            const response = await fetch(url, {
                cache: 'no-cache',
                headers: {
                    'Accept': 'application/json'
                }
            });

            if (!response.ok) {
                console.warn('[RouteManager] 获取服务端远程配置失败:', response.status);
                return { status: 'unavailable' };
            }

            const parsed = await this.parseServerConfigResponse(response);
            if (parsed.status !== 'ok') {
                console.debug('[RouteManager] 服务端远程配置被拒绝');
                return { status: 'rejected' };
            }
            return { status: 'ok', config: parsed.config };
        } catch (error) {
            console.warn('[RouteManager] 获取服务端远程配置异常:', error);
            return { status: 'unavailable' };
        }
    }

    private async parseServerConfigResponse(response: Response): Promise<ServerRemoteConfigParseResult> {
        const config = await this.readResponseJson(response);
        if (!this.isServerRemoteConfig(config)) {
            console.debug('[RouteManager] 服务端远程配置格式无效');
            return { status: 'invalid' };
        }
        const checksum = this.getResponseHeader(response, 'x-config-checksum')
            || (typeof config.checksum === 'string' ? config.checksum : '');

        if (checksum && !await verifyJsonChecksum(config, checksum)) {
            console.debug('[RouteManager] 服务端远程配置 checksum 校验失败');
            return { status: 'invalid' };
        }

        return { status: 'ok', config };
    }

    private isServerRemoteConfig(value: unknown): value is ServerRemoteConfig {
        if (!value || typeof value !== 'object') return false;
        const config = value as Partial<ServerRemoteConfig>;
        return config.schemaVersion === 1
            && typeof config.updatedAt === 'string'
            && Boolean(config.routes)
            && typeof config.routes === 'object';
    }

    private async readResponseJson(response: Response): Promise<unknown> {
        const textReader = (response as Response & { text?: () => Promise<string> }).text;
        if (typeof textReader === 'function') {
            return JSON.parse(await textReader.call(response));
        }
        return response.json();
    }

    private getResponseHeader(response: Response, name: string): string {
        const headers = (response as Response & { headers?: { get: (headerName: string) => string | null } }).headers;
        return headers?.get(name) || '';
    }

    private async buildServerConfigUrl(): Promise<string> {
        const manifest = chrome.runtime.getManifest();
        return buildServerApiUrl('/v1/config', {
            channel: 'stable',
            version: String(manifest?.version || 'unknown'),
            platform: this.detectPlatform(),
            locale: this.getLocale(),
        });
    }

    private detectPlatform(): string {
        try {
            const nav = navigator as NavigatorWithUserAgentData;
            const platform = String(nav.userAgentData?.platform || nav.platform || '').toLowerCase();
            if (platform.includes('win')) return 'windows';
            if (platform.includes('mac')) return 'macos';
            if (platform.includes('linux')) return 'linux';
            if (platform.includes('android')) return 'android';
            if (platform.includes('iphone') || platform.includes('ipad') || platform.includes('ios')) return 'ios';
            return platform || 'unknown';
        } catch {
            return 'unknown';
        }
    }

    private getLocale(): string {
        try {
            return navigator.language || 'en-US';
        } catch {
            return 'en-US';
        }
    }

    private convertServerConfigToRoutesConfig(config: ServerRemoteConfig): RemoteRoutesConfig {
        return {
            version: config.updatedAt || String(config.updatePolicy?.latestVersion || Date.now()),
            lastUpdated: config.updatedAt || new Date().toISOString(),
            updateInterval: 24 * 60 * 60 * 1000,
            remoteUrl: '/v1/config',
            // 按站点线路表逐站转换：服务端给了哪几站就收哪几站，没给的站点不入表
            // （缺格 ≠ 空表：缺格在合并时保持用户现状，不能被默认主线路覆盖掉）。
            services: SITE_LINE_TYPES.reduce<Partial<Record<ServiceType, RemoteRouteService>>>((acc, siteType) => {
                const group = config.routes?.[siteType];
                if (!group) return acc;
                const meta = SITE_LINE_TYPE_META[siteType];
                const service = this.convertServerRouteGroup(meta.label, group, routeFallbackPrimary(siteType));
                const hook = REMOTE_ROUTE_HOOKS[siteType];
                acc[siteType] = hook ? hook(service) : service;
                return acc;
            }, {}),
        };
    }

    private convertServerRouteGroup(
        name: string,
        routeGroup: ServerRemoteConfig['routes'][string],
        fallbackPrimary: string,
    ): RemoteRouteService {
        return {
            name,
            primary: typeof routeGroup.primary === 'string' && routeGroup.primary ? routeGroup.primary : fallbackPrimary,
            alternatives: Array.isArray(routeGroup.alternatives)
                ? routeGroup.alternatives
                    .filter(route => route && typeof route.url === 'string' && route.url && route.status !== 'disabled')
                    .map(route => ({
                        url: route.url,
                        region: 'global',
                        status: route.status || 'active',
                        addedAt: new Date().toISOString(),
                        description: route.description || '服务端线路',
                    }))
                : [],
        };
    }

    /**
     * 合并远程线路配置到用户设置
     * 保留用户自定义的线路和首选设置
     */
    private async mergeRemoteRoutes(remoteConfig: RemoteRoutesConfig): Promise<void> {
        await this.mutateRoutes((currentRoutes) => {
            // 按站点线路表逐站合并：远程给了哪一站就合并哪一站，没给的站点原样保留。
            // 此前这里只写了 javdb / javbus 两站，missav 的远程线路因此永远落不到设置里。
            const merged: Record<string, unknown> = { ...currentRoutes };
            for (const siteType of SITE_LINE_TYPES) {
                const remoteService = remoteConfig.services[siteType];
                // 远程没给这一站：保持现状。缺格按空表覆盖会把用户自配的线路与主线路抹掉。
                if (!remoteService) continue;
                merged[siteType] = mergeSiteRoute(currentRouteBlock(currentRoutes, siteType), remoteService);
            }
            // 返回合并后的 routes（保留用户的 preferredUrl 与其它站点段，如 missav）
            return merged as RouteSettings;
        });
        console.info('[RouteManager] 线路配置已合并，保留了用户自定义线路');
    }

    /**
     * 以「串行链 + 写前重读 + 字段级落盘」的方式修改 settings.routes 字段。
     *
     * settings 是单一巨型键，无法部分写入；直接「整读-改-整写」会抹掉
     * 其他 feature 在读取与写入之间完成的并发写。该方法是 routes 字段
     * 唯一允许的写入口（当前调用方为 mergeRemoteRoutes）。
     *
     * 已知残余风险：串行链是进程内互斥，不跨 Service Worker context；
     * 且写前重读与落盘之间仍存在微任务窗口，极端并发下无 CAS 兜底
     * （该路径 24 小时至多一次写，接受此风险，不做 storage 层写合并）。
     */
    private mutateRoutes(mutator: (currentRoutes: RouteSettings) => RouteSettings): Promise<void> {
        const run = this.settingsWriteChain.then(async () => {
            const base = await this.getSettings();
            const initialRoutes = base.routes || DEFAULT_ROUTES;
            const nextRoutes = mutator(initialRoutes);
            const fresh = await this.getSettings();
            fresh.routes = {
                ...nextRoutes,
                // javdb 一段要按编辑时间做并发保护（这一站的线路编辑时间戳是同步用的），
                // 其它站点保持本次合并结果：站点段缺格时回落到默认线路表，不炸落盘流程。
                javdb: reconcileBackgroundJavdbRoute<RouteBlock>(
                    currentRouteBlock(initialRoutes, 'javdb'),
                    currentRouteBlock(fresh.routes, 'javdb'),
                    currentRouteBlock(nextRoutes, 'javdb'),
                ),
            };
            await this.saveSettings(fresh);
        });
        this.settingsWriteChain = run.then(() => undefined, () => undefined);
        return run;
    }

    /**
     * 获取更新状态
     */
    private async getUpdateStatus(): Promise<RoutesUpdateStatus> {
        return new Promise((resolve) => {
            chrome.storage.local.get('routes_update_status', (result) => {
                // storage 回调可能以 undefined 调用（storage 异常/SW 生命周期边缘），必须兜底，
                // 否则回调内 throw 是异步 uncaught，外层接不住，Promise 永久挂死
                if (chrome.runtime.lastError || !result) {
                    resolve({ lastCheckTime: 0, lastUpdateTime: 0, currentVersion: '1.0.0' });
                    return;
                }
                resolve((result.routes_update_status as RoutesUpdateStatus | undefined) || {
                    lastCheckTime: 0,
                    lastUpdateTime: 0,
                    currentVersion: '1.0.0'
                });
            });
        });
    }

    /**
     * 保存更新状态
     */
    private async saveUpdateStatus(status: RoutesUpdateStatus): Promise<void> {
        return new Promise((resolve) => {
            chrome.storage.local.set({ routes_update_status: status }, () => {
                resolve();
            });
        });
    }

    /**
     * 保存设置
     */
    private async saveSettings(settings: ExtensionSettings): Promise<void> {
        return new Promise((resolve) => {
            chrome.storage.local.set({ settings }, () => {
                resolve();
            });
        });
    }

    /**
     * 获取设置
     */
    private async getSettings(): Promise<ExtensionSettings> {
        return new Promise((resolve) => {
            chrome.storage.local.get('settings', (result) => {
                if (chrome.runtime.lastError || !result) {
                    resolve({ routes: DEFAULT_ROUTES } as ExtensionSettings);
                    return;
                }
                resolve(result.settings || { routes: DEFAULT_ROUTES } as ExtensionSettings);
            });
        });
    }
}

/**
 * 获取线路管理器实例（便捷方法）
 */
export function getRouteManager(): RouteManager {
    return RouteManager.getInstance();
}

/**
 * 快捷方法：获取 JavDB 当前线路
 */
export async function getJavDBRoute(): Promise<string> {
    return getRouteManager().getCurrentRoute('javdb');
}

/**
 * 快捷方法：获取 JavBus 当前线路
 */
export async function getJavBusRoute(): Promise<string> {
    return getRouteManager().getCurrentRoute('javbus');
}

/**
 * 快捷方法：构建 JavDB URL
 */
export async function buildJavDBUrl(path: string): Promise<string> {
    return getRouteManager().buildUrl('javdb', path);
}

/**
 * 快捷方法：构建 JavBus URL
 */
export async function buildJavBusUrl(path: string): Promise<string> {
    return getRouteManager().buildUrl('javbus', path);
}

/**
 * 把地址里的域名换成这一站当前可用线路（按站点域名族认站，不再只认 javdb.com）。
 * 判不出站点、站点不走线路表、或站点还没登记线路时原样返回。
 * @param url 原始 URL（可以是 javdb.com，也可以是 javdb575.com 这类编号镜像）
 * @returns 换到当前线路后的 URL
 */
export async function replaceJavDBDomain(url: string): Promise<string> {
    if (!url) return url;
    try {
        const siteId = resolveSiteIdByUrl(url);
        if (!siteId || !(SITE_LINE_TYPES as readonly string[]).includes(siteId)) return url;
        const currentRouteObj = new URL(await getRouteManager().getCurrentRoute(siteId as ServiceType));
        const urlObj = new URL(url);
        urlObj.protocol = currentRouteObj.protocol;
        urlObj.host = currentRouteObj.host;
        return urlObj.toString();
    } catch (error) {
        console.error('[RouteManager] 替换域名失败:', error);
        return url;
    }
}

/**
 * 批量把地址里的域名换成当前可用线路（口径同 `replaceJavDBDomain`）。
 * @param urls URL 数组
 * @returns 替换后的 URL 数组
 */
export async function replaceJavDBDomains(urls: string[]): Promise<string[]> {
    return Promise.all(urls.map((url) => replaceJavDBDomain(url)));
}
