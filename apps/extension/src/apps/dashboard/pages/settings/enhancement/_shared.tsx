/**
 * @file _shared.tsx
 * @description 功能增强各子页签共享的 section 组件、特性元数据与工具函数
 * @module apps/dashboard/pages/settings/enhancement
 */
import { type ReactNode } from 'react';
import { BUILTIN_CATEGORY_DICTIONARY } from '@javdb/video-category-dict';
import type { DimKey } from '@javdb/video-category-dict';
import { EnhancementFeatureCard, type EnhancementFeatureMeta } from './EnhancementFeatureCard';
import type { CardPriorityInfo } from './listCardPriority';
import type { EnhancementSettingsFormState } from './enhancementSettingsModel';
// 站点外观包停用总闸：设置页的卡片状态与开关形态都按它派生，避免出现「点了没反应」的入口。
import { SITE_APPEARANCE_ENABLED } from '../../../../../features/siteAppearance';

/**
 * 演员页「默认过滤条件」影片类别维度分组（08-29-actor-passthrough-category-filter P2）：
 * 数据源内置类别字典（311 项快照），维度顺序与 JavDB /tags 页一致。
 * appliesToUrl = 该维度全部条目 appliesToUrl===true（c1/c4/c7）。
 */
export interface ActorCategoryDimension {
  key: DimKey;
  label: string;
  appliesToUrl: boolean;
  entries: { id: string; label: string }[];
}

export const ACTOR_CATEGORY_DIMENSIONS: ActorCategoryDimension[] = (() => {
  const source = BUILTIN_CATEGORY_DICTIONARY.sources[BUILTIN_CATEGORY_DICTIONARY.activeSite];
  return source.dimensionOrder
    .map((key) => {
      const dim = source.dimensions[key];
      const entries = (dim?.entries ?? []).map((e) => ({ id: e.id, label: e.label }));
      return {
        key,
        label: dim?.label ?? key,
        appliesToUrl: entries.length > 0 && (dim?.entries ?? []).every((e) => e.appliesToUrl === true),
        entries,
      };
    })
    .filter((d) => d.entries.length > 0);
})();

export const ENHANCEMENT_FEATURE_META: Record<string, EnhancementFeatureMeta> = {
  '列表增强总闸': {
    icon: '🎚️',
    status: '可用',
    tone: 'available',
    sites: 'JavDB',
    effect: '列表页增强的总开关。关闭后这条管线根本不装：卡片状态与收藏快捷按钮、视频预览、演员水印、演员穿透、列表显示控制、滚动翻页、点击增强、隐藏类过滤，以及「其他」页里的排序增强与影片热度特效都停止生效。',
    usage: '默认开启。子开关随总闸压制——总闸关掉后，子开关开着也不生效。重新打开即按各子开关原先的选择恢复。「内容过滤」是另一条链路，只跟自己的开关走，不受本开关压制。',
  },
  '内容过滤': { icon: '🎯', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV', effect: '在列表页按关键词、状态与演员过滤/隐藏影片卡片：关键词规则可隐藏、高亮或标记匹配内容（隐藏可整体或按规则单独关闭）；状态行可隐藏已看过、已浏览、VR 或想看的影片；演员行可隐藏黑名单、未收藏或无法识别演员的作品；影片类别过滤可勾选要隐藏的影片类别（命中=隐藏，依赖演员穿透）。JavBus 列表页支持关键词规则（标题、番号、发行日期字段），类别、演员在 JavBus 列表卡无数据源、相应规则不生效。', usage: '各开关相互独立，互不影响。' },
  '点击增强': { icon: '🖱️', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV + AVMOO + JAVLibrary', effect: '统一卡片和标题的点击行为，减少不必要的页面跳转。', usage: '适用于列表页和影片页相关作品区域。' },
  '视频预览': { icon: '🎬', status: '可用', tone: 'available', sites: 'JavDB + JavBus', effect: '悬停列表封面时播放预览片段。', usage: '需要所选预览源支持。' },
  '高清封面': { icon: '🖼️', status: '已弃用', tone: 'neutral', sites: '不适用（已弃用）', effect: 'JavDB 已默认使用高质量封面，保留该项仅为兼容旧设置。' },
  '演员水印': { icon: '🖍️', status: '可用', tone: 'available', sites: 'JavDB + JavBus + AVMOO + JAVLibrary', effect: '在影片封面角落显示演员订阅或黑名单状态。JavBus 封面顶部为原生状态宿主，水印落在封面左下、播放入口上方。' },
  '演员穿透': { icon: '🎭', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV（MissAV/JavBus 行位为推断形态，待真机转正）', effect: '在列表卡片标题下方常显前 3 位女性演员，更多可点击展开。', usage: '为可见卡片发起详情页请求并缓存 7 天，会增加网络与 CPU 开销。MissAV/JavBus 侧默认关闭，需在设置中单独启用对应站点位；JavBus 缓存键带站点前缀，与 MissAV 同番号互不串用。' },
  '列表显示控制': { icon: '📐', status: '可用', tone: 'available', sites: 'JavDB', effect: '调整列表列数和容器宽度以优化浏览体验。' },
  '快捷操作': { icon: '⚡', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV', effect: '在列表卡片上显示状态标签、状态快捷标识和收藏快捷按钮，可分别开关。' },
  '类别快捷操作': { icon: '🗂️', status: '可用', tone: 'available', sites: 'JavDB', effect: '影片页类别栏悬浮显示快捷屏蔽/新作品不入库操作。' },
  '资源标签': { icon: '🔖', status: '可用', tone: 'available', sites: 'JavDB', effect: '在列表卡片上标注中字、破解等资源证据。', usage: '仅来自列表原生标签与已验证的详情页磁力结果，不从标题猜测。' },
  'Emby/Jellyfin 入库显示': { icon: '📺', status: '可用', tone: 'available', sites: 'JavDB + JavBus + AVMOO + JAVLibrary', effect: '在列表页卡片显示 Emby / Jellyfin 三态胶囊：未添加 / 未入库 / 已入库；已入库为蓝紫渐变高亮，详情页命中索引时显示入库标签。JavDB 在标签行，JavBus 追加到信息区番号/日期之后（卡片窄时两枚服务器胶囊各占一行）。', usage: '沿用资料库设置的服务器配置与索引，不新增请求、不写数据；关闭时不显示任何入库胶囊。' },
  '本地媒体库匹配': {
    icon: '🗂️',
    status: '可选',
    tone: 'available',
    sites: 'JavDB',
    effect: '统一展示 115、Emby/Jellyfin 等本地资料库来源的精确匹配结果，并保留来源名称。',
    usageHelp: [
      '先在 115 设置中配置媒体库根目录并完成一次索引。',
      '列表卡片只在本地索引精确匹配番号时显示“115 已有”。',
      '目录名或模糊文件名不作为存在依据；未命中不会显示“不存在”。',
      '当前版本不在列表页实时搜索 115，避免连续浏览触发调用限流。',
    ],
    riskNotice: '115 接口和目录结构可能导致匹配不完整；当前只读取本地索引，连续实时查询可能触发调用限流。',
  },
  '相关清单解锁': { icon: '🔓', status: '可用', tone: 'available', sites: 'JavDB', effect: '解锁影片页的相关清单并展示本地信息。' },
  '源站存入清单集成 Jav助手清单': { icon: '📋', status: '可用', tone: 'available', sites: 'JavDB', effect: '在源站片源弹窗中显示并操作 Jav助手本地清单。' },
  '演员名称增强': { icon: '🎭', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV（跨站身份键=站点前缀，归一口径待拍板）', effect: '在影片页演员名称旁显示收藏、订阅和黑名单状态，并支持悬浮快捷收藏、拉黑、订阅新作。非 JavDB 站详情页演员链接同口径标记（默认无库记录即无变化）。' },
  '智能标题翻译': { icon: '🈳', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV', effect: '自动将日文标题翻译为中文。', usage: 'JavDB 走详情页增强链路；JavBus/MissAV 在详情页标题旁注入译文（追加或替换随显示模式，替换保留番号前缀）；翻译通道跟随传统翻译/AI 服务设置。' },
  '详情页增强': { icon: '🎛️', status: '可用', tone: 'available', sites: 'JavDB', effect: '影片详情页 UI 增强总开关（封面、标题、评论区、相关清单、外部入口等）。', usage: '关闭后详情页不注入增强 UI；状态同步与数据行为（想看同步、自动已看）不受影响。' },
  '状态标记/数据行为': { icon: '✅', status: '可用', tone: 'available', sites: 'JavDB', effect: '同步想看状态，并在推送 115 后自动标记已看。', usage: '属于数据行为，不受「详情页增强」主开关约束。' },
  '影片页收藏与评分': { icon: '⭐', status: '可用', tone: 'available', sites: 'JavDB + JavBus + AVMOO + JAVLibrary', effect: '在影片页提供本地收藏与评分能力。JavBus/AVMOO/JAVLibrary 详情标题行后另有四状态快捷按钮（屏蔽/收藏/已下载/已看），共用本子开关。', usage: '四状态按钮中屏蔽写入内容过滤黑名单，收藏/已下载/已看写入番号库记录。' },
  '外部入口面板': { icon: '🔗', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV + 123AV', effect: '统一管理影片详情页的在线可看、外部搜索和字幕搜索入口；123AV 番号页另提供 FC2 弹窗入口。', usage: '外部搜索和字幕搜索入口来源于搜索引擎设置中的分类。' },
  '演员备注': { icon: '📝', status: '可用', tone: 'available', sites: 'JavDB + JavBus', effect: '显示演员基础备注（年龄、身高、罩杯、引退）与 Wiki 外链。', usage: '数据源为 Wikipedia 和 xslist；开启后会增加页面增强阶段的请求与处理耗时。JavBus 侧挂演员页页头与详情页演员链接。' },
  '评论区增强': { icon: '💬', status: '可用', tone: 'available', sites: 'JavDB + JavBus', effect: '为评论区补充链接识别、破解和推送操作。', usage: '可分别开启评论突破、磁链点击和评论磁链推送 115。JavBus 详情页原生无评论区，开启后挂「评论」解锁面板，点击以同源 API 取全量评论（作者/评分/日期/点赞），失败保留重试。' },
  '破解FC2拦截': { icon: '🔓', status: '可用', tone: 'available', sites: 'JavDB', effect: '辅助打开被 FC2 拦截的影片信息。' },
  '锚点优化': { icon: '⚓', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV', effect: '在详情页提供稳定的预览和内容定位入口。', usage: 'JavDB 按钮顺序为：预览图、磁链下载、TOP；JavBus 为 TOP、磁力区（随详情页原生磁链表在位）；MissAV 为 TOP（评论区锚点待适配器绑定面考证）。' },
  '页内播放': { icon: '▶️', status: '实验', tone: 'available', sites: 'JavDB + JavBus + AVMOO + JAVLibrary', effect: '在列表卡封面左下显示「在线播放」入口，点开弹层后按番号去 MISSAV / JPTT / JavRate 找可播源，找到即用页内播放器播。JavDB 详情页封面右下也有入口；JavBus 详情页无信息栏，仅列表入口。', usage: '默认关闭。播放的是按番号在源站找到的版本，不是这行磁链本身；解析 10 秒预算、中字优先 4 秒窗，失败给换源、重试、复制直链。' },
  '磁力资源搜索': { icon: '🧲', status: '可用', tone: 'available', sites: 'JavDB + JavBus（详情页原生磁链工具）', effect: '聚合多个磁力来源并支持排序和并发控制。', usage: '支持 Sukebei、BTdig、BTSOW、Torrentz2 和 JavBus；并发与限流参数会影响请求压力。' },
  '演员操作按钮': { icon: '👤', status: '可用', tone: 'available', sites: 'JavDB + JavBus（JavBus 半边默认关，需演员页增强站点位；库内身份键带站点前缀，按钮位待真机转正）', effect: '为演员名称提供收藏、拉黑和订阅等快捷操作。' },
  '影片类别过滤': { icon: '🏷️', status: '可用', tone: 'available', sites: 'JavDB', effect: '浏览演员页时只显示勾选类别的影片，切换演员自动应用条件' },
  '影片分段显示': { icon: '🗓️', status: '可用', tone: 'available', sites: 'JavDB', effect: '按时间阈值在演员作品列表中插入分隔线。' },
  // 12-02 停用（入口保留、功能不生效）：status/tone 与卡内开关都由 SITE_APPEARANCE_ENABLED 派生，恢复该常量即回到「测试中」。
  'JavDB 页面外观包': { icon: '🎨', status: SITE_APPEARANCE_ENABLED ? '测试中' : '已停用', tone: SITE_APPEARANCE_ENABLED ? 'beta' : 'neutral', sites: 'JavDB', effect: '仅增强页面阅读层次，不改变原有业务交互。' },
  '排序增强': { icon: '↕️', status: '可用', tone: 'available', sites: 'JavDB + JavBus + AVMOO + JAVLibrary', effect: '提供列表排序控制和追加结果时的排序策略。JavBus 原生无排序行，新增顶部排序行：日期（原生序）/ 评分（收藏评分降序）/ 热度（新种标记），滚动追加后保持、会话记忆选择。', usage: 'JavDB 排序依据卡片评分；JavBus 列表卡无评分，评分模式按本机收藏评分排。' },
  '影片热度特效': { icon: '📈', status: '可用', tone: 'available', sites: 'JavDB + JavBus + AVMOO + JAVLibrary', effect: '突出列表中的热门影片。JavDB 按评分和评价数；JavBus 列表卡无评分，按站点新种标记（今日/昨日新種）加细描边与封面右下「热门」徽章。', usage: 'JavBus 热度即「最近出种」，不是站点评分。' },
  '启用滚动翻页': { icon: '📜', status: '可用', tone: 'available', sites: 'JavDB + JavBus', effect: '滚动到页面底部时自动加载下一页列表。', riskNotice: '连续加载会增加站点请求次数，遇到限速时请暂停或关闭。' },
  '超级排行榜': { icon: '🏆', status: '可用', tone: 'available', sites: 'JavDB', effect: '将 JavDB 排行榜入口替换为增强排行榜。' },
  '显示加载指示器': { icon: '⌛', status: '可用', tone: 'available', sites: 'JavDB', effect: '在增强任务执行期间显示加载和处理中状态。' },
  '跨线路登录态': { icon: '🔑', status: '可用', tone: 'available', sites: 'JavDB（各镜像线路）', usage: '移入卡片查看各线路状态，也可手动选择来源同步。' },
  '密码显示助手': { icon: '🔐', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV', effect: '按设置的手势或悬停方式显示密码明文。', usage: 'JavBus/MissAV 由通用口令框脚本覆盖全站密码输入框（含站点登录页）；详情页资源区提取码展示以站点口令框形态为准。' },
  '去除原站广告': { icon: '🚫', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV' },
  '访问录入番号库': { icon: '📥', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV', effect: '进入影片详情页自动标「已浏览」并写入本地番号库（三站行为一致）。', usage: '默认开启。关闭后访问即什么都不录：详情页不再自动标「已浏览」入库，「来源资料」采集同步停止；原站的看过/想看标记同步与历史数据不受本开关影响。' },
  '更换网页图标': { icon: '🔖', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV', effect: '详情页标签图标按本机记录状态更换：已看绿、想看蓝、已浏览黄；推送磁力链接处理中为橙、失败为红，结束后回到记录状态；无记录时保持站点原图标（三站行为一致）。', usage: '默认开启。关闭后立即恢复并保持站点原 favicon，不影响番号库数据与列表状态徽标。' },
  // 内置升格 9 项（2026-11-19 Batch B，默认开；sites=能力注册表/账本真实生效站点）
  '标签页标题状态后缀': { icon: '🏷️', status: '可用', tone: 'available', sites: 'JavDB', effect: '影片详情页标签页标题尾部按本机记录状态追加 [已观看]/[我想看]/[已浏览]。', usage: '默认开启。关闭后剥离已追加后缀且不再更新，不影响记录数据与列表状态徽标。' },
  '导航栏助手角标': { icon: '📍', status: '可用', tone: 'available', sites: 'JavDB', effect: '站点导航栏用户区追加扩展助手角标入口。', usage: '默认开启。关闭后当前页角标即时移除。' },
  '右键后台开新标签': { icon: '🖱️', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV + AVMOO + JAVLibrary', effect: '列表页卡片链接右键在后台新标签打开番号页。', usage: '默认开启。关闭后右键恢复浏览器原生行为；JavDB 列表页刷新后生效。' },
  '实体快捷收藏': { icon: '⚡', status: '可用', tone: 'available', sites: 'JavDB', effect: '影片详情页演员/标签/系列等实体链接旁提供快捷浏览与收藏入口。', usage: '默认开启。关闭后还原已增强链接并停止装配。' },
  '演员订阅入口': { icon: '🔔', status: '可用', tone: 'available', sites: 'JavBus + MissAV', effect: '演员页注入演员更新订阅面板（与本地订阅清单联动）。', usage: '默认开启。关闭后当前页面板立即移除，并不再装配。' },
  '来源资料面板': { icon: '📦', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV + AVMOO + JAVLibrary', effect: '详情页展示来源影片资料面板，并静默采集来源番号用于跨站卡片聚合。', usage: '默认开启。关闭后面板移除且停止采集，已采集数据保留。' },
  '原站收藏导入面板': { icon: '📥', status: '可用', tone: 'available', sites: 'JavBus + MissAV', effect: '收藏/清单页展示「导入原站收藏」入口面板。', usage: '默认开启。关闭后面板立即释放且不再重建。' },
  '清单页导出工具': { icon: '📤', status: '可用', tone: 'available', sites: 'JavDB', effect: '想看/已看/自定义清单页工具栏注入数据导出工具（选择页数+导出/停止）。', usage: '默认开启。关闭后不再注入工具条，页面刷新后消失。' },
  '观影数据采集': { icon: '📊', status: '可用', tone: 'available', sites: 'JavDB', effect: '影片详情页写入观影记录与页面标签计数，供洞察页统计。', usage: '默认开启。关闭后不再采集上报；既有统计数据保留，可在数据管理页清除。' },
};

export function EnhancementFeatureSection({
  title,
  description,
  priorityBadge = null,
  children,
}: {
  title: string;
  description?: ReactNode;
  /** 调度中心优先级徽章（仅 list 子页经 SettingSection 透传；缺省=不渲染） */
  priorityBadge?: CardPriorityInfo | null;
  children: ReactNode;
}) {
  const meta = ENHANCEMENT_FEATURE_META[title] ?? {
    icon: '✨',
    status: '可用',
    tone: 'available' as const,
  };
  return (
    <EnhancementFeatureCard title={title} description={description} meta={meta} priorityBadge={priorityBadge}>
      {children}
    </EnhancementFeatureCard>
  );
}

export const SettingSection = EnhancementFeatureSection;

export type TabProps = {
  form: EnhancementSettingsFormState;
  setToggle: <K extends keyof EnhancementSettingsFormState>(
    key: K,
    value: EnhancementSettingsFormState[K],
  ) => void;
  patchForm: (patch: Partial<EnhancementSettingsFormState>) => void;
};

export function parseNum(raw: string, fallback: number): number {
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function parseIntNum(raw: string, fallback: number): number {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

export {
  ACTOR_DEFAULT_TAG_OPTIONS,
  ACTOR_REMARKS_MODE_OPTIONS,
  ANCHOR_POSITION_OPTIONS,
  AUTO_MARK_STARS_OPTIONS,
  DEFAULT_ENHANCEMENT_SETTINGS_FORM,
  ENHANCEMENT_SUBTABS,
  getFilterActionLabel,
  LIST_SORTING_APPEND_OPTIONS,
  LIST_SORTING_POSITION_OPTIONS,
  MAGNET_SORT_OPTIONS,
  ONLINE_AVAILABILITY_SITE_OPTIONS,
  PASSWORD_SHOW_METHOD_OPTIONS,
  PREVIEW_SOURCE_OPTIONS,
  removeFilterRuleAt,
  setFilterRuleEnabled,
  toggleActorDefaultTag,
  toggleOnlineAvailabilitySite,
  TRANSLATION_DISPLAY_MODE_OPTIONS,
  TRANSLATION_PROVIDER_OPTIONS,
  WATERMARK_POSITION_OPTIONS,
} from './enhancementSettingsModel';
