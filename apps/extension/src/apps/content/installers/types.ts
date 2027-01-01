/**
 * @file types.ts
 * @description 站点增强 installer 注册表契约：每个增强 controller 声明能力、启用条件与装配函数，
 *              siteContent 主干只遍历注册表装配，新增增强=注册即装配（WP-A/B/C 照此写 installer）。
 * @module apps/content/installers
 */
import type { ContentFilterSiteProfile, ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import { VIDEO_SITE_IDS } from '../../../features/siteSupport/domain/dataKinds';
import type { createContentSiteRegistry } from '../../shared/siteRegistry';
import type { CardLayoutReflow } from '../../../features/listEnhancement/ui/cardLayoutReflow';

/**
 * 增强装配面的站点字面量——全站唯一手写处（TypeScript 的联合类型必须写死，这里就是
 * 写死的那一处）。它与站点名册的一致性由 `siteIdentitySingleSource.test.ts` 钉住：
 * 名册（`SITE_DATA_KINDS`）里「带影片数据」的站点集合与这份字面量对不上，当场红。
 * 新接入一个影片站：在名册登记种类后，把站点加进下面这一行（仅此一处，别处禁止再抄）。
 */
const CONTENT_SITE_IDS_LITERAL = ['javdb', 'javbus', 'missav', 'avmoo', 'javlibrary'] as const;

export type ContentSiteId = typeof CONTENT_SITE_IDS_LITERAL[number];

/**
 * 轻量内容站点字面量：123av 不进站点名册与线路表（无镜像线路语义、无影片数据种类），
 * 但详情增强面板要在它的番号页装配。名册一致性机判（siteIdentitySingleSource.test.ts）
 * 钉的是「带影片数据」站点集合，123av 不在其中，故装配面与功能声明面单独允许这个字面量。
 */
export const LIGHTWEIGHT_CONTENT_SITE_IDS = ['123av'] as const;

export type LightweightContentSiteId = typeof LIGHTWEIGHT_CONTENT_SITE_IDS[number];

/** 装配面/声明面允许的站点字面量：名册五站 + 轻量内容站点。 */
export type AssembleOnSiteId = ContentSiteId | LightweightContentSiteId;

/**
 * 运行期站点名单：从站点名册派生（有影片数据的站点），类型收口只在这一处断言。
 * 上面那份字面量与本数组的一致性有用例锁死，两者漂移即红。
 */
export const CONTENT_SITE_IDS: readonly ContentSiteId[] = VIDEO_SITE_IDS as readonly ContentSiteId[];


/** installer 装配与运行期可访问的站点运行时上下文（引用即最新，跨设置代际有效）。 */
export interface InstallerContext {
    /** 运行时站点 id（SiteId=string 透传，与 assembleOn/ContentSiteId 比较时按字面量收窄）。 */
    readonly siteId: string;
    readonly pageInstanceId: string;
    /** options.stateControls !== false；false 时 JavDB 保留旧状态所有权，gated 控制器不参与更新/刷新。 */
    readonly stateControlsEnabled: boolean;
    /** 当前设置代际的内容站点注册表（collection 导入面板跨代读取用）。 */
    getCollectionRegistry(): ReturnType<typeof createContentSiteRegistry>;
    /** 触发运行时状态刷新（与 focus/SITE_MOVIE:CHANGED 同一入口）。 */
    refreshStatuses(): void;
    /** 适配器声明的关键词过滤 DOM 形态；仅显式声明站点存在（JavDB 走遗留管线，无此声明）。 */
    readonly contentFilterProfile?: ContentFilterSiteProfile;
    /** 原生瀑布流站点的卡片注入物重排协调器（JavBus 装配）：快捷按钮走 flow 布局，关键词隐藏/卡片挂载后请求原生重排。 */
    readonly cardLayout?: CardLayoutReflow;
}

/** 单个增强 controller 的生命周期句柄；除 update/dispose 外均可缺省。 */
export interface EnhancementHandle {
    update(page: SitePage): void;
    refresh?(): void;
    /** 收到 settings-updated（站点未迁移）后应用新设置；语义由各 installer 自定义（configure/重建/仅释放等）。 */
    reconfigure?(next: ExtensionSettings, ctx: InstallerContext): void;
    dispose(): void;
}

/** 能力声明：feature 为 enhancement-settings META 表的功能卡标题，sites 为该实现在注册表口径下生效的站点集。 */
export interface InstallerFeatureDeclaration {
    readonly feature: string;
    readonly sites: AssembleOnSiteId[];
    /** 说明用：例如「经由列表卡过滤引擎」「受总开关约束」等，不参与机判。 */
    readonly note?: string;
}

export interface EnhancementInstaller {
    readonly id: string;
    /** R3 一致性机判的输入：声明为空数组表示该 controller 是数据基础设施、无 META 卡语义。 */
    readonly features: readonly InstallerFeatureDeclaration[];
    /** 默认 true：update/refresh 受 stateControls 门控；来源采集等只读装配设 false。 */
    readonly gatedByStateControls?: boolean;
    /** 缺省=全部站点装配；siteAdRemoval 现声明仅 javbus；detailEntryPanel 另含 123av（轻量内容站点）。 */
    readonly assembleOn?: readonly AssembleOnSiteId[];
    /** 详情页增强总闸（R6 草案）：true 时未来可受「详情页增强」主开关约束；WP-0 仅声明位，不参与装配判定。 */
    readonly gatedByDetailMaster?: boolean;
    create(ctx: InstallerContext, settings: ExtensionSettings): EnhancementHandle;
}
