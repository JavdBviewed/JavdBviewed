/**
 * JavDB / JavBus / MissAV 等已登记站点内容页的截图模糊保护。
 *
 * 该模块只负责页面内容的截图模糊，不初始化私密模式、密码或锁屏。
 *
 * 「管哪几站、这一站哪个页面算内容页、要糊哪些元素」都不在这里写死：
 * 站点集合来自站点名册（档案表在 `../domain/contentPageProfiles.ts`），
 * 域名判定来自线路表（`../domain/contentScreenshotScope.ts` → `features/siteSupport/domain/siteHosts.ts`），
 * 页面形态来自各站自己的路由分类。新站点登记进名册并补一份形态档案，
 * 这里就自动跟着多一格，不需要再改本文件的站点名或域名。
 */
import type { SiteHostRoutes } from '../../siteSupport';
import {
  contentPageKindOf,
  contentPageProfile,
  contentScreenshotSiteIds,
  parseContentPageKind,
  resolveContentPageShape,
  resolveContentScreenshotSiteId,
  type ContentPageKind,
  type ContentPageShape,
} from '../domain/contentScreenshotScope';

export type { ContentPageKind };

export interface ContentScreenshotSettings {
    enabled?: boolean;
    /**
     * 逐站开关。老配置只有 javdb / javbus 两格：名册里其它站点在这一格缺失时
     * 按「跟随功能开关」处理（也就是开着就保护），不因为缺这一格就静默不保护。
     */
    sites?: Partial<Record<string, boolean>>;
    /** 用户配置的线路：认站点时一并参考，镜像域名归到对应站点，与站点注册表同一口径 */
    routes?: SiteHostRoutes;
    blurIntensity?: number;
    // 10-06-site-privacy-blur：标题/图片子开关（缺省即双开）
    blurTitles?: boolean;
    blurImages?: boolean;
}

export function resolveContentScreenshotSettings(settings: {
    privacy?: {
        screenshotMode?: {
            enabled?: boolean;
            blurIntensity?: number;
            contentPages?: ContentScreenshotSettings;
        };
    };
    routes?: SiteHostRoutes;
} | undefined): ContentScreenshotSettings {
    const screenshotMode = settings?.privacy?.screenshotMode;
    const contentPages = screenshotMode?.contentPages;
    // 逐站取值按站点名册补齐整表：配置里没这一格就是「没关」，跟随功能开关
    const sites: Partial<Record<string, boolean>> = {};
    for (const siteId of contentScreenshotSiteIds()) {
        sites[siteId] = contentPages?.sites?.[siteId] !== false;
    }
    return {
        // 10-06-site-privacy-blur 语义翻转：内容页模糊仅由 contentPages 子范围决定
        // （不再 AND 截图模式总闸）；dashboard 侧 blurAreas/protectedElements/
        // autoBlurTrigger 仍随总闸（另链，零改动）。
        enabled: contentPages?.enabled === true,
        sites,
        routes: settings?.routes,
        blurIntensity: screenshotMode?.blurIntensity,
        blurTitles: contentPages?.blurTitles !== false,
        blurImages: contentPages?.blurImages !== false,
    };
}

type ContentLocation = Pick<Location, 'hostname' | 'pathname'> | URL;

const BLUR_CLASS = 'jdb-content-privacy-blur';
const BLUR_ATTRIBUTE = 'data-jdb-content-privacy-blur';
const STYLE_ID = 'jdb-content-privacy-blur-style';

/** 当前页面落在哪一站的哪一种形态；认不出站点或这一站没有形态档案就给 null。 */
function resolveContentPage(location: ContentLocation, routes?: SiteHostRoutes): {
    siteId: string;
    shape: ContentPageShape;
    kind: ContentPageKind;
} | null {
    const siteId = resolveContentScreenshotSiteId(location, routes);
    if (!siteId) return null;
    const shape = resolveContentPageShape(siteId, location);
    if (!shape) return null;
    if (!contentPageProfile(siteId, shape)) return null;
    return { siteId, shape, kind: contentPageKindOf(siteId, shape) };
}

export function getContentPageKind(location: ContentLocation, routes?: SiteHostRoutes): ContentPageKind | null {
    return resolveContentPage(location, routes)?.kind ?? null;
}

export function getContentPageBlurSelectors(location: ContentLocation, routes?: SiteHostRoutes): readonly string[] {
    const profile = profileOfContentPage(location, routes);
    return profile?.full ?? [];
}

export function getContentPageBlurSelectorGroups(location: ContentLocation, routes?: SiteHostRoutes): {
    titles: readonly string[];
    images: readonly string[];
} | null {
    const profile = profileOfContentPage(location, routes);
    return profile ? { titles: profile.titles, images: profile.images } : null;
}

/** 按页面地址取出这一页的模糊目标档案；先解成内容页类型再回查，两个入口共用一条判定。 */
function profileOfContentPage(location: ContentLocation, routes?: SiteHostRoutes) {
    const parsed = parseContentPageKind(getContentPageKind(location, routes));
    return parsed ? contentPageProfile(parsed.siteId, parsed.shape) : null;
}

export function isContentScreenshotEnabled(settings: ContentScreenshotSettings | undefined): boolean {
    return settings?.enabled === true;
}

/** 这一站的内容页保护开没开：配置里没这一格按「开」处理，只有显式 false 才算关。 */
export function isContentScreenshotSiteEnabled(
    settings: ContentScreenshotSettings | undefined,
    siteId: string | null | undefined,
): boolean {
    if (!siteId) return false;
    return settings?.sites?.[siteId] !== false;
}

export class ContentScreenshotBlurController {
    private observer: MutationObserver | null = null;
    private readonly protectedElements = new Set<HTMLElement>();
    private readonly document: Document;
    private readonly location: ContentLocation;
    private selectors: readonly string[] = [];
    private blurRadius = 8;

    constructor(doc: Document = document, location: ContentLocation = window.location) {
        this.document = doc;
        this.location = location;
    }

    initialize(settings: ContentScreenshotSettings | undefined): boolean {
        this.destroy();
        // 站点身份、页面形态、逐站开关三件事分开判：任何一处认不出来就是「这一页不归本功能管」，
        // 不再出现「判不出站点就顺手当作没开」那种把功能静默吃掉写法。
        const page = resolveContentPage(this.location, settings?.routes);
        if (!page || !isContentScreenshotEnabled(settings)) return false;
        if (!isContentScreenshotSiteEnabled(settings, page.siteId)) return false;
        const profile = contentPageProfile(page.siteId, page.shape);
        if (!profile) return false;

        // 10-06-site-privacy-blur L3 模式选择：双开=全集（与现网逐位一致，存量零变化）；
        // 仅标题=titles 组；仅图片=images 组；双关=空集（子范围 enabled 但无保护目标）。
        const titlesOn = settings?.blurTitles !== false;
        const imagesOn = settings?.blurImages !== false;
        this.selectors = titlesOn && imagesOn
            ? profile.full
            : titlesOn
                ? profile.titles
                : imagesOn
                    ? profile.images
                    : [];
        this.blurRadius = this.getBlurRadius(settings?.blurIntensity);
        this.injectStyles();
        this.protectMatchingElements(this.document);
        this.observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                mutation.addedNodes.forEach((node) => {
                    if (node instanceof HTMLElement) this.protectMatchingElements(node);
                });
            }
        });
        this.observer.observe(this.document.documentElement, { childList: true, subtree: true });
        return true;
    }

    update(settings: ContentScreenshotSettings | undefined): boolean {
        return this.initialize(settings);
    }

    destroy(): void {
        this.observer?.disconnect();
        this.observer = null;
        for (const element of this.protectedElements) {
            element.classList.remove(BLUR_CLASS);
            element.removeAttribute(BLUR_ATTRIBUTE);
        }
        this.protectedElements.clear();
        this.document.getElementById(STYLE_ID)?.remove();
        this.selectors = [];
    }

    private protectMatchingElements(root: Document | HTMLElement): void {
        const candidates = new Set<HTMLElement>();
        for (const selector of this.selectors) {
            try {
                if (root instanceof HTMLElement && root.matches(selector)) candidates.add(root);
                root.querySelectorAll(selector).forEach((element) => {
                    if (element instanceof HTMLElement) candidates.add(element);
                });
            } catch {
                // 选择器由内置常量提供，单个无效选择器不应阻断其他保护区域。
            }
        }

        for (const element of candidates) {
            if (element.closest(`.${BLUR_CLASS}`)) continue;
            element.classList.add(BLUR_CLASS);
            element.setAttribute(BLUR_ATTRIBUTE, 'true');
            this.protectedElements.add(element);
        }
    }

    private injectStyles(): void {
        const style = this.document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `.${BLUR_CLASS} { filter: blur(${this.blurRadius}px); }`;
        (this.document.head || this.document.documentElement).appendChild(style);
    }

    private getBlurRadius(intensity: number | undefined): number {
        if (!Number.isFinite(intensity)) return 8;
        return Math.max(4, Math.min(16, Math.round(Number(intensity) * 1.6)));
    }
}
