/**
 * @file types.ts
 * @description 站点增强 installer 注册表契约：每个增强 controller 声明能力、启用条件与装配函数，
 *              siteContent 主干只遍历注册表装配，新增增强=注册即装配（WP-A/B/C 照此写 installer）。
 * @module apps/content/installers
 */
import type { ContentFilterSiteProfile, ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { createContentSiteRegistry } from '../../shared/siteRegistry';

export type ContentSiteId = 'javdb' | 'javbus' | 'missav';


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
    readonly sites: ContentSiteId[];
    /** 说明用：例如「经由列表卡过滤引擎」「受总开关约束」等，不参与机判。 */
    readonly note?: string;
}

export interface EnhancementInstaller {
    readonly id: string;
    /** R3 一致性机判的输入：声明为空数组表示该 controller 是数据基础设施、无 META 卡语义。 */
    readonly features: readonly InstallerFeatureDeclaration[];
    /** 默认 true：update/refresh 受 stateControls 门控；来源采集等只读装配设 false。 */
    readonly gatedByStateControls?: boolean;
    /** 缺省=全部站点装配；siteAdRemoval 现声明仅 javbus。 */
    readonly assembleOn?: readonly ContentSiteId[];
    /** 详情页增强总闸（R6 草案）：true 时未来可受「详情页增强」主开关约束；WP-0 仅声明位，不参与装配判定。 */
    readonly gatedByDetailMaster?: boolean;
    create(ctx: InstallerContext, settings: ExtensionSettings): EnhancementHandle;
}
