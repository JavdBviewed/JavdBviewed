/**
 * @file enhancementMultisiteConsistency.test.ts
 * @description 功能卡「适用站点」声明 ≡ 能力注册表/遗留管线的双向机判（规划 R3：假阳性/假阴性都红）。
 *              实现集 = ENHANCEMENT_INSTALLERS 各 installer 的 features 声明 ∪ JavDB 遗留管线账本；
 *              遗留账本带 javdbContent.ts 源码锚点断言，防止账本静默腐化。
 * @module tests/dom
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENHANCEMENT_FEATURE_META } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/_shared';
import { ENHANCEMENT_INSTALLERS } from '../../apps/extension/src/apps/content/installers';

const SRC = join(__dirname, '../../apps/extension/src');
const META_SITE_TOKENS: Record<string, string> = { JavDB: 'javdb', JavBus: 'javbus', MissAV: 'missav', AVMOO: 'avmoo', JAVLibrary: 'javlibrary', '123AV': '123av' };

/** META sites 文案 → 站点集；括号说明剥离，未注册 token 直接失败（新增写法必须显式登记）。 */
function parseMetaSites(sites: string): Set<string> | null {
    if (sites.includes('不适用')) return null; // 已弃用条目：无生效站点，不参与机判
    const bare = sites.replace(/[（(][^）)]*[)）]/g, '').trim();
    const tokens = bare.split(/\s*\+\s*/).filter(Boolean);
    const set = new Set<string>();
    for (const token of tokens) {
        const site = META_SITE_TOKENS[token];
        if (!site) throw new Error(`未识别的适用站点写法: "${token}"（完整文案 "${sites}"）`);
        set.add(site);
    }
    return set;
}

/**
 * JavDB 遗留总线实现的卡面能力账本（installer 注册表之外的既有实现）。
 * 每条锚点字符串必须出现在锚点文件源码中，防止账本静默腐化；
 * file 相对 apps/extension/src。混合站点卡的 JavDB 半边同样落在本账本。
 */
const LEGACY_JAVDB_FEATURES: Array<{ feature: string; file: string; anchor: string }> = [
    // 列表增强总闸（12-08）：声明 JavDB，锚点取内容脚本里实际读这个总闸的地方——
    // 门关掉时整条 listEnhancement 管线连注册都不做（javdbContent.ts），这就是它的实现。
    { feature: '列表增强总闸', file: 'apps/content/javdbContent.ts', anchor: 'enableListEnhancement !== false' },
    { feature: '点击增强', file: 'features/listEnhancement/listEnhancementManager.ts', anchor: 'ui/clickEnhancement' },
    { feature: '视频预览', file: 'features/listEnhancement/listEnhancementManager.ts', anchor: 'enableVideoPreview' },
    { feature: '演员水印', file: 'features/listEnhancement/listEnhancementManager.ts', anchor: 'application/actorWatermark' },
    { feature: '演员穿透', file: 'features/listEnhancement/listEnhancementManager.ts', anchor: 'createActorPenetrationRuntime' },
    { feature: '启用滚动翻页', file: 'features/listEnhancement/listEnhancementManager.ts', anchor: 'scrollPaging' },
    { feature: '列表显示控制', file: 'features/listEnhancement/ui/listDisplayControl.ts', anchor: 'columnCount' },
    { feature: '资源标签', file: 'features/listEnhancement/content/resourceTagIndex.ts', anchor: 'resourceTag' },
    { feature: 'Emby/Jellyfin 入库显示', file: 'features/embyLibrary/content/statusBadges.ts', anchor: 'onlyShowInLibraryOnList' },
    // 快捷按钮的门控收进 shared/utils/listEnhancementGates 后，账本锚点改指消费点的门函数名
    // （与下方「访问录入番号库」「更换网页图标」两条同口径：锚点=门槛函数，不再锚开关字段）
    { feature: '快捷操作', file: 'features/listEnhancement/content/statusQuickActions.ts', anchor: 'isListStatusQuickActionEnabled' },
    { feature: '类别快捷操作', file: 'apps/content/javdbContent.ts', anchor: 'categoryQuickActionsManager' },
    { feature: '内容过滤', file: 'apps/content/javdbContent.ts', anchor: 'contentFilterManager' },
    { feature: '磁力资源搜索', file: 'apps/content/javdbContent.ts', anchor: 'magnetSearchManager' },
    { feature: '页内播放', file: 'apps/content/javdbContent.ts', anchor: 'inlinePlayerEntryController' },
    { feature: '去除原站广告', file: 'apps/content/javdbContent.ts', anchor: 'applySiteAdRemoval' },
    { feature: '源站存入清单集成 Jav助手清单', file: 'apps/content/javdbContent.ts', anchor: 'installSiteFavoritesSync' },
    { feature: '演员名称增强', file: 'apps/content/javdbContent.ts', anchor: 'actorEnhancementManager' },
    { feature: '演员操作按钮', file: 'apps/content/javdbContent.ts', anchor: 'actorQuickActionsManager' },
    { feature: '演员备注', file: 'apps/content/javdbContent.ts', anchor: 'buildActorRemarksNode' },
    { feature: '智能标题翻译', file: 'apps/content/javdbContent.ts', anchor: 'translation' },
    { feature: '排序增强', file: 'apps/content/javdbContent.ts', anchor: 'sorting' },
    { feature: '影片热度特效', file: 'apps/content/javdbContent.ts', anchor: 'popularity' },
    { feature: '影片类别过滤', file: 'apps/content/javdbContent.ts', anchor: 'resolveCategoryFilterEnabled' },
    { feature: '详情页增强', file: 'apps/content/javdbContent.ts', anchor: 'videoDetail' },
    { feature: '状态标记/数据行为', file: 'apps/content/javdbContent.ts', anchor: 'checkAndUpdateVideoStatus' },
    { feature: '外部入口面板', file: 'apps/content/javdbContent.ts', anchor: 'onlineAvailability' },
    { feature: '影片分段显示', file: 'apps/content/javdbContent.ts', anchor: '影片分段显示' },
    { feature: '超级排行榜', file: 'apps/content/javdbContent.ts', anchor: 'initializeSuperRankingNav' },
    { feature: '显示加载指示器', file: 'apps/content/javdbContent.ts', anchor: 'showEnhancementLoading' },
    { feature: '跨线路登录态', file: 'apps/content/javdbContent.ts', anchor: 'installCrosslineLoginPrompt' },
    { feature: '密码显示助手', file: 'apps/content/javdbContent.ts', anchor: 'PasswordHelper' },
    { feature: 'JavDB 页面外观包', file: 'apps/content/javdbContent.ts', anchor: 'siteAppearanceManager' },
    { feature: '锚点优化', file: 'apps/content/javdbContent.ts', anchor: 'anchorOptimizationManager' },
    { feature: '评论区增强', file: 'apps/content/javdbContent.ts', anchor: 'isCommentQuickSearchActive' },
    { feature: '破解FC2拦截', file: 'features/fc2Breaker/index.ts', anchor: 'fc2' },
    { feature: '影片页收藏与评分', file: 'features/videoDetail/favoriteRating.ts', anchor: 'favorite' },
    { feature: '相关清单解锁', file: 'features/relatedLists/index.ts', anchor: 'relatedList' },
    { feature: '本地媒体库匹配', file: 'features/drive115/content/libraryStatusBadges.ts', anchor: '本地媒体库' },
    { feature: '访问录入番号库', file: 'features/videoDetail/pageHandler.ts', anchor: 'isVisitRecordingDetailEnabled' },
    { feature: '更换网页图标', file: 'features/videoStatus/statusManager.ts', anchor: 'isStatusFaviconEnabled' },
    // 内置升格 9 项（2026-11-19 Batch B）：JavDB 侧执行点账本
    { feature: '标签页标题状态后缀', file: 'features/videoStatus/statusManager.ts', anchor: 'isStatusTitleSuffixEnabled' },
    { feature: '导航栏助手角标', file: 'apps/content/pageChrome.ts', anchor: 'resyncNavbarBadge' },
    { feature: '右键后台开新标签', file: 'apps/content/javdbContent.ts', anchor: 'isRightClickBackgroundEnabled' },
    { feature: '实体快捷收藏', file: 'apps/content/javdbContent.ts', anchor: 'isEntityQuickCollectionEnabled' },
    { feature: '清单页导出工具', file: 'features/pageExport/content/index.ts', anchor: 'isPageExportToolbarEnabled' },
    { feature: '观影数据采集', file: 'features/insights/contentCollector.ts', anchor: 'isInsightsCollectionEnabled' },
];

/**
 * 全站注入型脚本承载的跨站能力账本（WP-B2：不经 installer 注册表、也不在 javdbContent 总线）。
 * 「密码显示助手」在 JavBus/MissAV 由 passwordHelper-standalone（<all_urls> 通用口令框）覆盖，
 * 属零缺口声明对齐；断言锚点防止脚本或 manifest 注册被移除后声明静默失效。
 */
const STANDALONE_COVERAGE: Array<{ feature: string; file: string; anchors: string[]; sites: string[] }> = [
    {
        feature: '密码显示助手',
        file: 'content/passwordHelper-standalone.ts',
        anchors: ['input[type=password]', 'enablePasswordHelper', 'isCoveredByMainContentScript'],
        sites: ['javbus', 'missav'],
    },
];
const MANIFEST_FILE = join(SRC, 'manifest.json');

describe('适用站点声明 ≡ 实现（双向机判）', () => {
    it('遗留账本锚点全部在位（账本未腐化）', () => {
        for (const { feature, file, anchor } of LEGACY_JAVDB_FEATURES) {
            const source = readFileSync(join(SRC, file), 'utf8');
            expect(source, `遗留账本「${feature}」锚点 ${anchor} 已不在 ${file}`).toContain(anchor);
        }
    });

    it('全站注入型账本锚点在位且已注册进 manifest', () => {
        for (const { feature, file, anchors } of STANDALONE_COVERAGE) {
            const source = readFileSync(join(SRC, file), 'utf8');
            for (const anchor of anchors) {
                expect(source, `全站注入账本「${feature}」锚点 ${anchor} 已不在 ${file}`).toContain(anchor);
            }
            expect(readFileSync(MANIFEST_FILE, 'utf8'), `全站注入账本「${feature}」脚本未在 manifest 注册`).toContain(`${file.replace(/\.ts$/, '')}`);
        }
    });

    it('installer 声明的功能键都存在于 META 表（实现侧无孤儿声明）', () => {
        for (const installer of ENHANCEMENT_INSTALLERS) {
            for (const declared of installer.features) {
                expect(ENHANCEMENT_FEATURE_META, `installer ${installer.id} 声明了 META 不存在的功能「${declared.feature}」`).toHaveProperty(declared.feature);
            }
        }
    });

    it('每张适用站点卡：声明站点集 ≡ installer∪遗留 实现站点集', () => {
        const implemented = new Map<string, Set<string>>();
        const record = (feature: string, site: string) => {
            if (!implemented.has(feature)) implemented.set(feature, new Set());
            implemented.get(feature)!.add(site);
        };
        for (const installer of ENHANCEMENT_INSTALLERS) {
            for (const declared of installer.features) {
                for (const site of declared.sites) record(declared.feature, site);
            }
        }
        for (const { feature } of LEGACY_JAVDB_FEATURES) record(feature, 'javdb');
        for (const { feature, sites } of STANDALONE_COVERAGE) {
            for (const site of sites) record(feature, site);
        }

        const falsePositive: string[] = []; // 声明了但没实现
        const falseNegative: string[] = []; // 实现了但没声明
        for (const [feature, meta] of Object.entries(ENHANCEMENT_FEATURE_META)) {
            if (!meta.sites) continue;
            const expected = parseMetaSites(meta.sites);
            if (expected === null) continue;
            const actual = implemented.get(feature) ?? new Set<string>();
            for (const site of expected) if (!actual.has(site)) falseNegative.push(`${feature}: 声明 ${site} 但无实现`);
            for (const site of actual) if (!expected.has(site)) falsePositive.push(`${feature}: ${site} 已实现但未声明`);
        }
        expect(falsePositive, `假阳性（实现了但 META 未声明）:\n${falsePositive.join('\n')}`).toEqual([]);
        expect(falseNegative, `假阴性（META 声明了但无实现）:\n${falseNegative.join('\n')}`).toEqual([]);
    });

    it('三站已对齐口径逐字锁定（行为锁，改动需同步 installer 声明）', () => {
        expect(ENHANCEMENT_FEATURE_META['内容过滤'].sites).toBe('JavDB + JavBus + MissAV');
        expect(ENHANCEMENT_FEATURE_META['快捷操作'].sites).toBe('JavDB + JavBus + MissAV');
        expect(ENHANCEMENT_FEATURE_META['外部入口面板'].sites).toBe('JavDB + JavBus + MissAV + 123AV');
        expect(ENHANCEMENT_FEATURE_META['磁力资源搜索'].sites).toBe('JavDB + JavBus（详情页原生磁链工具）');
        expect(ENHANCEMENT_FEATURE_META['去除原站广告'].sites).toBe('JavDB + JavBus + MissAV');
        const movieCards = ENHANCEMENT_INSTALLERS.find(i => i.id === 'movieCards')!;
        expect(movieCards.features.map(f => f.feature)).toEqual(['快捷操作', '内容过滤']);
        for (const f of movieCards.features) expect([...f.sites].sort()).toEqual(['javbus', 'missav']);
        // WP-B：外部入口面板 installer 声明面与 META 对齐（JavDB 半边由遗留链路口径承担；123AV 番号页 FC2 入口 P1-d）
        const detailEntryPanel = ENHANCEMENT_INSTALLERS.find(i => i.id === 'detailEntryPanel')!;
        expect(detailEntryPanel.features.map(f => f.feature)).toEqual(['外部入口面板']);
        for (const f of detailEntryPanel.features) expect([...f.sites].sort()).toEqual(['123av', 'javbus', 'missav']);
        // WP-B2：密码显示助手三站对齐（JavBus/MissAV 半边由 passwordHelper-standalone 全站注入覆盖，零缺口声明）
        expect(ENHANCEMENT_FEATURE_META['密码显示助手'].sites).toBe('JavDB + JavBus + MissAV');
        // WP-B2：锚点优化 installer 声明面与 META 对齐（JavDB 半边由遗留 anchorOptimizationManager 链路承担）
        expect(ENHANCEMENT_FEATURE_META['锚点优化'].sites).toBe('JavDB + JavBus + MissAV');
        const detailAnchors = ENHANCEMENT_INSTALLERS.find(i => i.id === 'detailAnchors')!;
        expect(detailAnchors.features.map(f => f.feature)).toEqual(['锚点优化']);
        for (const f of detailAnchors.features) expect([...f.sites].sort()).toEqual(['javbus', 'missav']);
        // WP-B2：智能标题翻译 installer 声明面与 META 对齐（JavDB 半边由遗留 videoDetail/enhancer 链路承担）
        expect(ENHANCEMENT_FEATURE_META['智能标题翻译'].sites).toBe('JavDB + JavBus + MissAV');
        const titleTranslation = ENHANCEMENT_INSTALLERS.find(i => i.id === 'titleTranslation')!;
        expect(titleTranslation.features.map(f => f.feature)).toEqual(['智能标题翻译']);
        for (const f of titleTranslation.features) expect([...f.sites].sort()).toEqual(['javbus', 'missav']);
        // 基础行为对齐（2026-11-18）：访问录入番号库/更换网页图标 JavDB 半边由遗留详情入库与 statusManager 管线承担，
        // JavBus/MissAV 半边由 movieStatus 能力位链路与 statusFavicon installer 承担。
        expect(ENHANCEMENT_FEATURE_META['访问录入番号库'].sites).toBe('JavDB + JavBus + MissAV');
        const movieStatusAutoRecord = ENHANCEMENT_INSTALLERS.find(i => i.id === 'movieStatus')!;
        expect(movieStatusAutoRecord.features.map(f => f.feature)).toEqual(['访问录入番号库']);
        for (const f of movieStatusAutoRecord.features) expect([...f.sites].sort()).toEqual(['javbus', 'missav']);
        expect(ENHANCEMENT_FEATURE_META['更换网页图标'].sites).toBe('JavDB + JavBus + MissAV');
        const statusFavicon = ENHANCEMENT_INSTALLERS.find(i => i.id === 'statusFavicon')!;
        expect(statusFavicon.features.map(f => f.feature)).toEqual(['更换网页图标']);
        for (const f of statusFavicon.features) expect([...f.sites].sort()).toEqual(['javbus', 'missav']);
    });
});

describe('META 表声明卫生', () => {
    // 非功能卡文案（区块头/操作按钮/提示），不参与「Tab 用到→META 必须有」机判。
    const NON_FEATURE_TITLES = new Set(['清除记录', '使用帮助', '确认同步登录态', '功能增强设置', '功能增强仍在测试中', '查看当前页面功能编排',
        // 卡内 AlertBox 标题（非功能卡名）
        '调用限制提示',
        // V4 调度中心页面化：工具栏 tooltip 文案（非功能卡名）
        '返回功能增强设置', '刷新（数据每 5 秒自动更新，此为手动即时刷新）', '停止当前所有活动任务（需二次确认）', '清空全局任务快照与持久化状态（需二次确认）']);
    const enhancementDir = join(SRC, 'apps/dashboard/pages/settings/enhancement');
    const dirTitles = new Set<string>();
    for (const name of readdirSync(enhancementDir)) {
        if (!name.endsWith('.tsx') || name.includes('.test.')) continue;
        for (const m of readFileSync(join(enhancementDir, name), 'utf8').matchAll(/title="([^"]+)"/g)) dirTitles.add(m[1]);
    }

    it('页面引用的功能卡标题都在 META 表（无 fallback 裸卡）', () => {
        const missing = [...dirTitles].filter(t => !NON_FEATURE_TITLES.has(t) && !(t in ENHANCEMENT_FEATURE_META));
        expect(missing, `以下卡片被设置页引用但 META 表缺「适用站点」声明: ${missing.join('、')}`).toEqual([]);
    });

    // 本用例随死条目清理启用（该提交同时把 layout 条目锁 36→35）。
    it('META 表条目都被设置页引用（无死条目）', () => {
        const dead = Object.keys(ENHANCEMENT_FEATURE_META).filter(k => !dirTitles.has(k));
        expect(dead, `META 表存在无引用的死条目: ${dead.join('、')}`).toEqual([]);
    });
});
