/**
 * @file enhancementSettingsPage.layout.test.ts
 * @description 功能增强设置页布局回归测试
 * @module apps/dashboard/pages/settings/enhancement
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const pageSource = [
  readFileSync(join(here, 'EnhancementSettingsPage.tsx'), 'utf8'),
  readFileSync(join(here, 'ListTab.tsx'), 'utf8'),
  readFileSync(join(here, 'VideoTab.tsx'), 'utf8'),
  readFileSync(join(here, 'ActorTab.tsx'), 'utf8'),
  readFileSync(join(here, 'OtherTab.tsx'), 'utf8'),
  readFileSync(join(here, '_shared.tsx'), 'utf8'),
].join('\n');
const cardSource = readFileSync(join(here, 'EnhancementFeatureCard.tsx'), 'utf8');
const treePanelSource = readFileSync(join(here, 'EnhancementFeatureTreePanel.tsx'), 'utf8');
const changelogBarSource = readFileSync(join(here, 'SettingsChangeLogBar.tsx'), 'utf8');
const orchViewSource = readFileSync(join(here, 'OrchestratorPageView.tsx'), 'utf8');
const orchBridgeSource = readFileSync(join(here, 'orchestratorViewBridge.ts'), 'utf8');
const pageStyleSource = readFileSync(join(here, 'enhancementSettingsPage.css'), 'utf8');
const reactFullPageIdsSource = readFileSync(join(here, '..', 'shared', 'reactFullPageIds.ts'), 'utf8');
const settingsMountSource = readFileSync(
  join(here, '..', '..', '..', '..', '..', 'dashboard', 'tabs', 'mount.ts'),
  'utf8',
);
const legacySettingsSource = readFileSync(
  join(here, '..', '..', '..', '..', '..', 'dashboard', 'tabs', 'settings', 'index.ts'),
  'utf8',
);

describe('EnhancementSettingsPage layout', () => {
  it('routes the enhancement settings page to the React implementation', () => {
    expect(reactFullPageIdsSource).toContain("'enhancement-settings'");
    expect(settingsMountSource).toContain('mountEnhancementSettingsPage');
    expect(legacySettingsSource).toContain('isReactFullSettingsPage');
    for (const pageId of ['cloud-settings', 'drive-settings', 'media-library-settings', 'enhancement-settings']) {
      expect(reactFullPageIdsSource).toContain(`'${pageId}'`);
    }
  });

  it('drops the legacy info strip and locks it out of the page header (11-20-banner-merge)', () => {
    // 11-20 拍板：info 横幅整条并入 BETA 高亮横幅，旧条与旧句不得回潮（再现即红）。
    // GitHub Issues 链接随合并保留在 BETA 正文内，href 沿用原值不变。
    expect(pageSource).not.toContain('className="enhancement-notice"');
    expect(pageSource).not.toContain('列表、影片、演员页增强覆盖的站点和页面结构较多');
    expect(pageSource).not.toContain('部分能力可能受源站改版影响');
    expect(pageSource).not.toContain('遇到异常可以到');
    expect(pageSource).toContain('GitHub Issues');
    expect(pageSource).toContain('https://github.com/JavdBviewed/JavdBviewed/issues');
  });

  it('keeps the shared highlighted beta notice carrying the merged feedback guidance', () => {
    expect(pageSource).toContain("import { SettingsHighlightNotice }");
    expect(pageSource).toContain('<SettingsHighlightNotice');
    expect(pageSource).toContain('功能增强仍在测试中');
    expect(pageSource).toContain('badge="Beta"');
    expect(pageSource).toContain('tone="warning"');
    expect(pageSource).toContain('个别能力会随源站页面结构调整；开启前请阅读卡片内的效果说明和调用限制提示。遇到异常欢迎到');
    expect(pageSource).toContain('反馈现象、截图和日志。');
  });

  it('keeps scheduling as a top-level two-option slider without diagnostics controls', () => {
    // V4：页签行升级为「调度工具栏」，二档 seg 接真键；11-20 lead 裁决终稿=遗留 radio 同词
    // 「智能调度 | 立即增强」（immediate 真语义诚实措辞；真·手动触发一次=独立立项，不造动作按钮）。
    expect(pageSource).toContain('id="enhancementSchedulingBar"');
    expect(pageSource).toContain('data-enh-v4="toolbar"');
    expect(pageSource).toContain('data-scheduling-mode-control');
    expect(pageSource).toContain('role="radiogroup"');
    expect(pageSource).toContain('id="videoEnhancementSchedulingModeSmart"');
    expect(pageSource).toContain('id="videoEnhancementSchedulingModeImmediate"');
    expect(pageSource).toContain("patchForm({ videoEnhancementSchedulingMode: 'smart' })");
    expect(pageSource).toContain("patchForm({ videoEnhancementSchedulingMode: 'immediate' })");
    // 档名=遗留 radio 同词（lead 11-20 裁决定稿「智能调度 | 立即增强」，
    // settings-enhancement.html:24/26 逐字；model label 仅数据源 label 不再作 seg 文案）
    expect(pageSource).toMatch(/>\s*智能调度\s*</);
    expect(pageSource).toMatch(/>\s*立即增强\s*</);
    // 负断言：旧两版档名不回潮（model 逐字版与更早歧义版）
    expect(pageSource).not.toContain('智能调度（推荐）');
    expect(pageSource).not.toContain('打开后立即增强');
    expect(pageSource).not.toMatch(/手动调度/);
    // 状态行随两档联动如实描述让路策略（smart=throttled / immediate=allowed 不节流）
    expect(pageSource).toContain("'智能调度 · 后台让路节流，按优先级错峰执行'");
    expect(pageSource).toContain("'立即增强 · 页面加载时不节流，不等待错峰调度'");
    expect(pageSource).not.toContain("'打开后立即增强 · 不节流，页面加载即全量执行，首屏开销更大'");
    // 调度模式 seg 不再与 Tabs 混排（V4 已移除子页签 Tabs 组件）
    expect(pageSource).not.toContain('<Tabs');
    expect(pageSource).not.toContain('showAlarmDiagnosticsBtn');
    expect(pageSource).not.toContain('增强任务调度方式');
  });

  it('keeps the legacy Google translation API field hidden from the React page', () => {
    expect(pageSource).not.toContain('id="traditionalApiKey"');
    expect(pageSource).not.toContain('API 密钥（可选）');
  });

  it('restores the orchestration entry and collapsible configuration cards', () => {
    // V4：入口改「切视图+URL 锚点」，弹窗路径由桥接层在 #orchestrator 视图内挂载（P4）
    expect(pageSource).toContain('id="showOrchestratorBtn"');
    expect(pageSource).toContain('调度中心 →');
    expect(pageSource).toContain('id="backFromOrchestratorBtn"');
    expect(pageSource).toContain('← 返回增强设置');
    expect(pageSource).toContain('setView(\'orchestrator\')');
    expect(pageSource).toContain('<OrchestratorPageView />');
    expect(pageSource).toContain("parseEnhancementHash(window.location.hash)");
    expect(orchViewSource).toContain('id="orchestratorViewHost"');
    expect(pageStyleSource).toContain("[id$='Config']");
    expect(pageStyleSource).toContain('max-height: 0');
    expect(pageStyleSource).toContain('max-height: 10000px');
    expect(pageStyleSource).toContain(':focus-within');
  });

  it('mounts the orchestrator as a page view via modal-subtree relocation', () => {
    // 桥接层：整体搬迁遗留 #orchestratorModal 子树，退出搬回 home；逻辑层按 ID 渲染零改动
    expect(orchBridgeSource).toContain('REQUIRED_ORCHESTRATOR_DOM_IDS');
    expect(orchBridgeSource).toContain("host.appendChild(modal)");
    expect(orchBridgeSource).toContain("'dashboard-modals-root'");
    expect(orchBridgeSource).toContain("ORCHESTRATOR_INLINE_CLASS = 'enh-orch-inline'");
    expect(orchBridgeSource).toContain("ORCHESTRATOR_TIMELINE_CLASS = 'enh-orch-timeline'");
    expect(orchViewSource).toContain('enterOrchestratorInlineView');
    expect(orchViewSource).toContain('openEnhancementOrchestrator');
    expect(orchViewSource).toContain('closeEnhancementOrchestratorView');
    expect(orchViewSource).toContain('exitOrchestratorInlineView');
    expect(orchViewSource).toContain('data-enh-orch-seg');
    expect(orchViewSource).toContain('data-enh-orch-export-toggle');
    // 危险操作两步确认，禁用原生弹窗
    expect(orchViewSource).toContain('data-enh-orch-danger');
    expect(orchViewSource).toContain('确认停止？');
    expect(orchViewSource).toContain('确认清空？');
    expect(orchViewSource).toContain('DANGER_RESET_MS');
    expect(orchViewSource).not.toContain('window.confirm');
    expect(orchViewSource).not.toContain('window.alert');
    expect(orchViewSource).not.toContain('orchestratorFullscreenBtn');
    // 内嵌 CSS：去遮罩固定定位、隐藏 header/footer、时间线单列聚焦
    expect(pageStyleSource).toContain('.modal-overlay.enh-orch-inline');
    expect(pageStyleSource).toContain('.enh-orch-inline .modal-header');
    expect(pageStyleSource).toContain('.enh-orch-inline.enh-orch-timeline #orchestratorGrid');
  });

  it('aligns orchestrator visuals with the layout demo (metrics groups / dag phase columns / danger separation)', () => {
    // 真机反馈·演示对齐（Batch C）：指标 15 项归三组卡行、DAG 由层×阶段矩阵改四阶段列卡、危险组以竖分隔线隔开
    const modalsPartialSource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'dashboard', 'partials', 'modals', 'dashboard-modals.html'),
      'utf8',
    );
    const orchRenderSource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'dashboard', 'tabs', 'settings', 'enhancement', 'orchestrator', 'orchestratorRender.ts'),
      'utf8',
    );
    const legacyStyleSource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'dashboard', 'tabs', 'settings', 'enhancement', 'EnhancementSettings.ts'),
      'utf8',
    );
    // 1) 指标三分组：组标题 + 分隔线 + 行式样式
    expect(modalsPartialSource).toContain('orch-metrics-row');
    for (const group of ['任务概况', '耗时统计', '批次与子任务']) {
      expect(modalsPartialSource, `指标组缺失：${group}`).toContain(`<h6>${group}</h6>`);
    }
    expect(modalsPartialSource.match(/class="msep"/g)?.length).toBe(2);
    expect(legacyStyleSource).toContain('.orch-metrics-row .mgrp h6');
    expect(legacyStyleSource).not.toContain('grid-template-columns:110px 180px');
    // 2) DAG 阶段列卡：渲染结构 + 样式；旧矩阵类彻底退场
    expect(orchRenderSource).toContain('orch-dagcols');
    expect(orchRenderSource).toContain('PHASE_TITLE[phase]');
    expect(orchRenderSource).toContain('class="dkids"');
    expect(orchRenderSource).not.toContain('orch-dag-layer-hdr');
    expect(legacyStyleSource).toContain('.orch-dagcols .dnode:hover');
    expect(legacyStyleSource).not.toContain('.orch-dag-grid');
    // 3) 危险组分隔线（视图结构 + 样式）
    expect(orchViewSource).toContain('enh-v4-orch-vdiv');
    expect(orchViewSource).toContain('enh-v4-orch-danger');
    expect(pageStyleSource).toContain('.enh-v4-orch-vdiv');
    // 4) 内嵌工具栏条带化 + 连接状态药丸（状态点用 currentColor 跟随 renderer 写色）
    expect(pageStyleSource).toContain('#orchestratorConnectionStatus::before');
    expect(pageStyleSource).toContain('.enh-orch-inline .orchestrator-toolbar');
  });

  it('overrides relocated-modal inline geometry so nothing is clipped in page flow (11-19 遮盖静态修)', () => {
    // 真机「遮盖」根因嫌疑：骨架 partial 的内联 style（94vw/88vh/overflow/footer display:flex）
    // 优先级高于非 !important 的页面覆盖规则；仅内嵌作用域加 !important，弹窗语境（partial 原值）不动。
    const modalsPartialSource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'dashboard', 'partials', 'modals', 'dashboard-modals.html'),
      'utf8',
    );
    const contentOverride = pageStyleSource.match(/\.enh-orch-inline #orchestratorModalContent\s*\{([^}]*)\}/)?.[1] || '';
    expect(contentOverride).toMatch(/width:\s*100%\s*!important/);
    expect(contentOverride).toMatch(/max-width:\s*none\s*!important/);
    expect(contentOverride).toMatch(/max-height:\s*none\s*!important/);
    const chromeOverride = pageStyleSource.match(/\.enh-orch-inline \.modal-footer[^{]*\{([^}]*)\}/)?.[1] || '';
    expect(chromeOverride).toMatch(/display:\s*none\s*!important/);
    const scrollOverride = pageStyleSource.match(/\.enh-orch-inline #orchestratorPhases[^{]*\{([^}]*)\}/)?.[1] || '';
    expect(scrollOverride).toMatch(/max-height:\s*none\s*!important/);
    // 内嵌遮罩基线规则仍生效（回归锁）：拉回文档流 + 高度自适应抵消遗留 height:100%
    const overlayOverride = pageStyleSource.match(/\.modal-overlay\.enh-orch-inline\s*\{([^}]*)\}/)?.[1] || '';
    expect(overlayOverride).toMatch(/position:\s*static/);
    expect(overlayOverride).toMatch(/height:\s*auto/);
    // 弹窗语境证据：partial 内联值保留（两用语义不互侵）
    expect(modalsPartialSource).toContain('width:94vw');
    expect(modalsPartialSource).toContain('max-height: 88vh');
  });

  it('teardown guards React deletion timing so relocated skeleton is never swallowed (11-19 返回按钮真链路修)', () => {
    // 集成测证实现场：React 19 卸载时宿主子树先出 document，cleanup 里 getElementById 落空
    // → 骨架悬空被吞（返回后重入/弹窗语境全部坏死）。桥接须持活引用兜底，视图须有删除救援。
    expect(orchBridgeSource).toContain('lastLiveModal');
    expect(orchBridgeSource).toMatch(/isConnected\s*===\s*false/);
    expect(orchBridgeSource).toContain('findInlineControl');
    expect(orchViewSource).toContain('MutationObserver');
    expect(orchViewSource).toContain('takeRecords');
    // 救援判据精确到宿主被摘（enter 期 home→host 合法移动不触发——曾回归误杀）；
    // 判据锚点=enter 写入的 data-enh-orch-host 属性（模块级常量，测试替身语境不悬空）
    expect(orchBridgeSource).toContain("data-enh-orch-host");
    expect(orchViewSource).toMatch(/hostSwept/);
    expect(orchViewSource).toContain('[data-enh-orch-host]');
  });

  it('lays out V4 tree + single-card stage + changelog footer', () => {
    // 页面骨架：左树 + 右舞台 + 底栏；tabpanel 常驻渲染由 CSS 单卡显隐（不再 hidden 切换）
    expect(pageSource).toContain('<EnhancementFeatureTreePanel');
    expect(pageSource).toContain('data-enh-v4="layout"');
    expect(pageSource).toContain('data-enh-v4="stage"');
    expect(pageSource).toContain('className="enh-v4-tabpanel"');
    expect(pageSource).not.toContain('hidden={subtab');
    expect(pageSource).toContain('<SettingsChangeLogBar');
    // 舞台选中钩子与常驻展开
    expect(pageSource).toContain('enh-v4-stage-active');
    expect(pageSource).toContain('enh-v4-tabpanel-active');
    expect(pageStyleSource).toContain('.enh-v4-layout section.enh-v4-stage-active .enhancement-feature-card__details');
    expect(pageStyleSource).toContain('.enh-v4-tabpanel-active > div > :not(section[data-enhancement-feature])');
    // 左树：行=图标+名称+可用胶囊+优先级胶囊+行内滑块开关（真机反馈：checkbox 方框改 Toggle，
    // 与卡片区同款形态；role=switch/aria-checked/Space-Enter 键盘可达由 Toggle + 行 onKeyDown 承担）
    expect(treePanelSource).toContain('data-enh-tree-slug');
    expect(treePanelSource).toContain('getFeaturePriorityBadge');
    expect(treePanelSource).toContain('<Toggle');
    expect(treePanelSource).toContain("size=\"sm\"");
    expect(treePanelSource).toContain("event.key === 'Enter'");
    expect(treePanelSource).not.toContain('enh-v4-mini-switch');
    expect(treePanelSource).toContain('is-selected');
    expect(treePanelSource).toContain('is-off');
    expect(treePanelSource).not.toContain('全选此组');
    // 调度 seg 垂直居中样式锁（真机四修 11-20）：dashboard 全局 `button{height:36px}` 曾把按钮
    // 撑到 36px，顶对齐向下悬出 26px 内容盒，文字低于胶囊中线约 5px（harness 量测 gapSeg=11/1）。
    // 修复=行钉内容盒(grid-auto-rows:100%+place-items:stretch)+按钮 height:100% 撑满行；
    // 旧魔数规则（line-height:32px / min-height:26px / place-items:center）负断言防回潮。
    expect(pageStyleSource).toContain('[data-scheduling-mode-control]');
    expect(pageStyleSource).toMatch(/\[data-scheduling-mode-control\]\s*\{[^}]*grid-auto-rows:\s*100%/);
    expect(pageStyleSource).toMatch(/\[data-scheduling-mode-control\]\s*\{[^}]*place-items:\s*stretch/);
    expect(pageStyleSource).toMatch(/\[data-scheduling-mode-control\]\s+button\s*\{[^}]*height:\s*100%/);
    expect(pageStyleSource).toMatch(/\[data-scheduling-mode-control\]\s+button\s*\{[^}]*min-height:\s*0/);
    expect(pageStyleSource).toMatch(/\[data-scheduling-mode-control\]\s+button\s*\{[^}]*line-height:\s*1/);
    expect(pageStyleSource).not.toContain('line-height: 32px');
    expect(pageStyleSource).not.toMatch(/\[data-scheduling-mode-control\]\s*\{[^}]*place-items:\s*center/);
    expect(pageStyleSource).not.toMatch(/\[data-scheduling-mode-control\][^}]*\{[^}]*min-height:\s*26px/);
    expect(pageSource).toContain('contentClassName="enh-v4-content-wide"');
    expect(pageStyleSource).toContain('min(1440px, calc(100% - 48px))');
    expect(pageStyleSource).toContain('360px minmax(0, 1fr)');
    // 底栏：最近变更 + 两步式清空（禁 confirm 弹窗）
    expect(changelogBarSource).toContain('最近变更');
    expect(changelogBarSource).toContain('确认清空');
    expect(changelogBarSource).not.toContain('window.confirm');
    // 变更日志挂保存入口（diff 上次落盘值，写失败不断主链路）
    expect(pageSource).toContain('appendSettingsChangeLog');
    expect(pageSource).toContain('savedFormRef.current = nextForm');
    // 锚点：选中即写带前缀 hash + hashchange 监听 + 深链直达
    expect(pageSource).toContain("window.addEventListener('hashchange', onHashChange)");
    expect(pageSource).toContain('toDashboardHash(anchor)');
    expect(pageSource).toContain('encodeFeatureHash(selectedSlug)');
  });

  it('uses the legacy feature-card hierarchy inside the React settings page', () => {    expect(pageSource).toContain("from './EnhancementFeatureCard'");
    expect(pageSource).toContain('EnhancementFeatureCard');

    expect(cardSource).toContain('enhancement-feature-status');
    expect(cardSource).toContain("from '../shared/AlertBox'");
    expect(cardSource).toContain('title="调用限制提示"');
    expect(cardSource).not.toContain('enhancement-risk-notice');
    expect(pageStyleSource).toContain('.enhancement-feature-card__master');
    expect(pageStyleSource).toContain('.enhancement-feature-card__details');
  });

  it('keeps master-toggle hover feedback and readable input carets', () => {
    expect(pageStyleSource).toContain(".enhancement-feature-card__master [data-ui-pattern='setting-toggle-row']");
    expect(pageStyleSource).not.toContain(".enhancement-feature-card__master [data-ui-pattern='setting-toggle-row'] {\n  padding: 0;\n  background: transparent;");
    expect(pageStyleSource).toContain('caret-color: currentColor');
  });

  it('keeps the site appearance package in other enhancements with independent fallbacks', () => {
    expect(pageSource).toContain('JavDB 页面外观包');
    expect(pageSource).toContain('enableSiteAppearance');
    expect(pageSource).toContain('siteAppearanceListCards');
    expect(pageSource).toContain('siteAppearanceDetailAndRelated');
    expect(pageSource).toContain('siteAppearanceMagnetList');
    expect(pageSource).toContain('siteAppearancePreviewImages');
    expect(pageSource).toContain('siteAppearanceAutoExpandReplaceTip');
  });

  it('keeps the site ad removal section in the other-enhancements tab (position lock)', () => {
    const videoTabSource = readFileSync(join(here, 'VideoTab.tsx'), 'utf8');
    const otherTabSource = readFileSync(join(here, 'OtherTab.tsx'), 'utf8');
    expect(otherTabSource).toContain('title="去除原站广告"');
    expect(otherTabSource).toContain('id="siteAdRemovalEnabled"');
    expect(otherTabSource).toContain('id="siteAdRemovalRemovePromoButtons"');
    expect(otherTabSource).toContain('id="siteAdRemovalRemoveExtraAds"');
    expect(videoTabSource).not.toContain('title="去除原站广告"');
    expect(videoTabSource).not.toContain('id="siteAdRemovalEnabled"');
    expect(videoTabSource).not.toContain('id="siteAdRemovalRemovePromoButtons"');
    expect(videoTabSource).not.toContain('id="siteAdRemovalRemoveExtraAds"');
    expect(pageSource).not.toContain('magnetBlockMojContent');
  });

  it('keeps the loaded-content limit warning on list sorting', () => {
    const otherTabSource = readFileSync(join(here, 'OtherTab.tsx'), 'utf8');
    expect(otherTabSource).not.toContain('list-sorting-warning');
    expect(otherTabSource).toContain('<AlertBox type="warn">');
    expect(otherTabSource).toContain('只包含当前页面已显示的影片');
  });

  it('places local media-library matching in other enhancements with its 115 guidance', () => {
    expect(pageSource).toContain('title="本地媒体库匹配"');
    expect(pageSource).toContain('enableLibraryMatchStatus');
    expect(cardSource).toContain('enhancement-usage-help');
    expect(cardSource).toContain('usageHelp');
    expect(cardSource).toContain('enhancement-feature-card__header-actions');
    expect(cardSource).toContain('fa-question-circle');
    expect(pageSource).toContain('先在 115 设置中配置媒体库根目录并完成一次索引');
  });

  it('keeps list quick-action capabilities under the merged 快捷操作 card', () => {
    expect(pageSource).toContain('title="快捷操作"');
    expect(pageSource).toContain('id="showStatusBadge"');
    expect(pageSource).toContain('id="enableStatusQuickAction"');
    expect(pageSource).toContain('id="enableListFavoriteQuickAction"');
  });

  it('does not merge independent legacy video and other feature cards', () => {
    for (const title of [
      '相关清单解锁',
      '源站存入清单集成 Jav助手清单',
      '破解FC2拦截',
      '锚点优化',
      '排序增强',
      '影片热度特效',
      '启用滚动翻页',
      '超级排行榜',
      '显示加载指示器',
    ]) {
      expect(pageSource).toContain(`title="${title}"`);
    }
  });

  it('keeps metadata for every rendered feature card so titles never fall back to a generic icon', () => {
    for (const title of [
      '内容过滤',
      '点击增强',
      '视频预览',
      '高清封面',
      '演员水印',
      '列表显示控制',
      '快捷操作',
      '本地媒体库匹配',
      '详情页增强',
      '演员名称增强',
      '智能标题翻译',
      '状态标记/数据行为',
      '影片页收藏与评分',
      '外部入口面板',
      '相关清单解锁',
      '源站存入清单集成 Jav助手清单',
      '演员备注',
      '评论区增强',
      '破解FC2拦截',
      '锚点优化',
      '磁力资源搜索',
      '演员操作按钮',
      '影片类别过滤',
      '影片分段显示',
      'JavDB 页面外观包',
      '排序增强',
      '影片热度特效',
      '启用滚动翻页',
      '超级排行榜',
      '显示加载指示器',
      '密码显示助手',
    ]) {
      expect(pageSource).toContain(`'${title}': {`);
    }
  });

  it('keeps legacy usage explanations for external, review, anchor, magnet, and actor features', () => {
    for (const text of [
      '检测 FANZA、Jable、${siteDisplayName',
      '评论区突破显示限制',
      '按钮顺序（从上到下）',
      '搜索源说明',
      '智能兼容',
    ]) {
      expect(pageSource).toContain(text);
    }
  });

  it('keeps the merged content filter card as a default-collapsed hover drawer with grouped rows', () => {
    // 09-29 裁决：内容过滤卡恢复默认收拢 + hover 展开 + 离开收拢（与其他卡一致）；
    // alwaysExpanded 机制整体移除（无使用点）；键命名空间不变（display.*/listEnhancement.*），控件 id 与原页一致（设置搜索锚点）。
    const listTabSource = readFileSync(join(here, 'ListTab.tsx'), 'utf8');

    // 两个独立 section 消失（不再以 section 形态存在）
    expect(listTabSource).not.toContain('title="番号过滤"');
    expect(listTabSource).not.toContain('title="演员过滤（列表）"');
    expect(listTabSource).not.toContain('PlainSettingSection');

    // 合并卡 + alwaysExpanded 机制从机制源与全部使用点消失（默认收拢由 EFC data-expanded 初值 0 保证）
    expect(cardSource).not.toContain('alwaysExpanded');
    expect(pageSource).not.toContain('alwaysExpanded');
    expect(listTabSource).toContain('title="内容过滤"');
    expect(listTabSource).toContain('content-filter-group__label');
    expect(listTabSource).toContain('>番号 / 状态</div>');
    expect(listTabSource).toContain('>演员（列表）</div>');
    expect(listTabSource).toContain("from './listFilterFields'");

    // 位置锁定：内容过滤卡 → 卡头主开关 → 番号 / 状态组 → 演员（列表）组 → 规则块（enableContentFilter 门控，组后）→ 点击增强
    const order = [
      'title="内容过滤"',
      'id="enableContentFilter"',
      '番号 / 状态',
      '演员（列表）',
      'id="contentFilterConfig"',
      'title="点击增强"',
    ];
    let cursor = -1;
    for (const marker of order) {
      const at = listTabSource.indexOf(marker, cursor + 1);
      expect(at, `marker ${marker} after previous`).toBeGreaterThan(cursor);
      cursor = at;
    }

    // 稳定控件 id（与原「显示设置」页一致，设置搜索锚点不漂移）；
    // id 字面量集中定义在 listFilterFields.ts，ListTab 通过 field.id 渲染
    const fieldsSource = readFileSync(join(here, 'listFilterFields.ts'), 'utf8');
    for (const id of [
      'hideViewed',
      'hideBrowsed',
      'hideVR',
      'hideWant',
      'hideInMediaLibrary',
      'hideRealWatched',
      'hideBlacklistedActorsInList',
      'hideNonFavoritedActorsInList',
      'hideUnrecognizedActorsInList',
      'hideSubscribedActorsInList',
    ]) {
      expect(fieldsSource).toContain(`id: '${id}'`);
    }
  });

  it('renders the category filter as a switch + per-category checkboxes inside the 4-tab card (09-29-cftabs)', () => {
    const listTabSource = readFileSync(join(here, 'ListTab.tsx'), 'utf8');
    const legacySource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'dashboard', 'partials', 'tabs', 'settings-enhancement.html'),
      'utf8',
    );

    // 卡内 4-tab（番号过滤 / 演员过滤 / 影片类别过滤 / 内容过滤）；三态 SettingCycleRow 已删除
    expect(listTabSource).toContain("from '../../../../../ui/patterns/SettingTabs/SettingTabs'");
    expect(listTabSource).not.toContain('SettingCycleRow');
    for (const pane of [
      "id: 'numeric'",
      "label: '番号过滤'",
      "id: 'actor'",
      "label: '演员过滤'",
      "id: 'category'",
      "label: '影片类别过滤'",
      "id: 'rules'",
      "label: '内容过滤'",
    ]) {
      expect(listTabSource).toContain(pane);
    }
    expect(listTabSource).not.toContain('id="categoryFilterMode"');
    expect(listTabSource).not.toContain('影片类别过滤（黑名单）');

    // 类别过滤行=普通总开关（旧三态 id 消失）+ 门控确认块/未生效提示/选择区；通用 Checkbox 勾选类别
    expect(listTabSource).toContain('id="enableCategoryFilter"');
    expect(listTabSource).toContain('label="启用影片类别过滤"');
    expect(listTabSource).toContain('id="categoryFilterEnabledConfirm"');
    expect(listTabSource).toContain('id="categoryFilterEnabledConfirmApply"');
    expect(listTabSource).toContain('id="categoryFilterEnabledConfirmCancel"');
    expect(listTabSource).toContain("from '../../../../../ui/primitives/Checkbox/Checkbox'");

    // 子序：演员（列表）组 → 类别总开关 → 确认块/未生效提示/选择区 → 关键词规则块
    const order = [
      '>演员（列表）</div>',
      'id="enableCategoryFilter"',
      'id="categoryFilterEnabledConfirm"',
      'id="categoryFilterConfig"',
      'id="contentFilterConfig"',
    ];
    let cursor = -1;
    for (const marker of order) {
      const at = listTabSource.indexOf(marker, cursor + 1);
      expect(at, `marker ${marker} after previous`).toBeGreaterThan(cursor);
      cursor = at;
    }

    // 门控确认块必含句 + 两路按钮 + 未生效提示 + 选择区语义
    expect(listTabSource).toContain('此功能会增加性能开销与源站的请求量');
    expect(listTabSource).toContain('类别数据来自穿透详情请求，不另起请求');
    expect(listTabSource).toContain('启用演员穿透并开启');
    expect(listTabSource).toContain('未生效');
    expect(listTabSource).toContain('从列表隐藏该类别的影片');
    expect(listTabSource).not.toContain('勾选要保留的影片类别');

    // 搜索索引：内容过滤 h4 块=checkbox#enableCategoryFilter（三态 button 条目消失）；
    // 演员页旧条目（L1218 块）保留不动
    expect(legacySource).toContain('<input type="checkbox" id="enableCategoryFilter">');
    expect(legacySource).toContain('<label for="enableCategoryFilter">影片类别过滤</label>');
    expect(legacySource).not.toContain('id="categoryFilterMode"');
    expect(legacySource).toContain('<h6 class="enhancement-feature-name">🎯 影片类别过滤</h6>');
  });

  it('keeps the hideNonFavoritedActorsInList label aligned with the popup short copy', () => {
    // label 不变（与 popup 既有短文案逐字一致）；描述 2026-09-28 actor-favorited-field 换真白名单口径：
    // 收藏 = ActorRecord.favorited（缺省 = 已收藏），拉黑与收藏正交，旧止血口径（收藏≈未拉黑）作废。
    const expectedLabel = '隐藏未收藏演员的作品';
    const expectedDescription =
      '隐藏匹配演员全部未收藏的列表页作品。演员库内演员默认为已收藏，可在演员页将个别演员设为未收藏。无法匹配到演员的作品不受影响；演员库为空时本开关不生效。';
    const fieldsSource = readFileSync(join(here, 'listFilterFields.ts'), 'utf8');
    expect(fieldsSource).toContain(`label: '${expectedLabel}'`);
    expect(fieldsSource).toContain(`description: '${expectedDescription}'`);
    expect(fieldsSource).not.toContain('隐藏匹配演员全在黑名单中的作品');
    // legacy 静态设置页同文案同步（搜索锚点 label 不漂移）
    const legacySource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'dashboard', 'partials', 'tabs', 'settings-enhancement.html'),
      'utf8',
    );
    expect(legacySource).toContain(`<label for="hideNonFavoritedActorsInList">${expectedLabel}</label>`);
    expect(legacySource).toContain(`<p class="input-description">${expectedDescription}</p>`);
    expect(legacySource).not.toContain('隐藏匹配演员全在黑名单中的作品');
    // popup 既有短文案逐字一致（popup 侧零改动，这里锁一致性）
    const popupSource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'apps', 'popup', 'bootstrap.ts'),
      'utf8',
    );
    expect(popupSource).toContain(`'${expectedLabel}'`);
  });

  it('keeps the hideSubscribedActorsInList copy aligned across dashboard / legacy shell / popup (09-30-popup-actorfilter-subscribed)', () => {
    const expectedLabel = '隐藏已订阅演员的作品';
    const fieldsSource = readFileSync(join(here, 'listFilterFields.ts'), 'utf8');
    // dashboard 第 4 条演员过滤字段（ListTab actor pane 泛化 map 自动渲染）
    expect(fieldsSource).toContain(`label: '${expectedLabel}'`);
    // 描述必须含两条口径：仅统计启用中的订阅 / 订阅管理在新作品页
    expect(fieldsSource).toContain('仅统计启用中的订阅');
    expect(fieldsSource).toContain('订阅管理在新作品页');
    // legacy 静态壳同步（双壳一致性；搜索锚点不漂移）
    const legacySource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'dashboard', 'partials', 'tabs', 'settings-enhancement.html'),
      'utf8',
    );
    expect(legacySource).toContain(`<input type="checkbox" id="hideSubscribedActorsInList">`);
    expect(legacySource).toContain(`<label for="hideSubscribedActorsInList">${expectedLabel}</label>`);
    // popup 第 8 张卡同文案 + 短标签
    const popupSource = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'apps', 'popup', 'bootstrap.ts'),
      'utf8',
    );
    expect(popupSource).toContain(`'${expectedLabel}'`);
    expect(popupSource).toContain("'已订阅演员'");
    expect(popupSource).toContain("getElementById('toggleHideSubscribedActorsContainer')");
    // Item1：勾选框图标（✓ / .toggle-icon）已从 popup 侧移除
    expect(popupSource).not.toContain("className = 'toggle-icon'");
    const popupCss = readFileSync(join(here, '..', '..', '..', '..', '..', 'popup', 'popup.css'), 'utf8');
    expect(popupCss).not.toContain('.toggle-icon');
    expect(popupCss).toContain('margin-right: 8px;');
    // Item1 视觉裁决（coord 09-30 批复加一行）：.toggle-button 由 space-between 改 flex-start，
    // 使滑块与文字相邻贴齐，margin-right: 8px 真正生效（原真机 gap 57-74px 应消失）。
    // 锚定在 .toggle-button 本体规则内断言，避免全仓 flex-start 宽松匹配造成假绿。
    const toggleButtonRule = popupCss.match(/^\.toggle-button \{[^}]*\}/m)?.[0] ?? '';
    expect(toggleButtonRule.length).toBeGreaterThan(0);
    expect(toggleButtonRule).toContain('justify-content: flex-start;');
    expect(toggleButtonRule).not.toContain('justify-content: space-between;');
  });

  it('wires the two media-library popup toggles to their containers (09-30-popup-media-library-toggles)', () => {
    // popup「番号过滤」列新增 2 张媒体库卡。键为存量（display.hideInMediaLibrary / hideRealWatched，
    // 由 09-30-media-library-hide-filter 全量落盘），本线只补 popup UI：
    // 1) 两容器 popup.html 存在 + bootstrap.ts getElementById 接线（coord 要求的交叉锁）
    // 2) 卡上短文案（已入媒体库 / 真实已看）— 10-01-popup-filter-labels 短标签去「隐藏」二字
    // 3) aria-label 全句与 dashboard listFilterFields 的 label 逐字一致（走 createToggleButton 的
    //    displayLabel + stateText 组装，与既有 4 张番号卡同构，helper 零改动）
    const popupBootstrap = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'apps', 'popup', 'bootstrap.ts'),
      'utf8',
    );
    const popupHtml = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'popup', 'popup.html'),
      'utf8',
    );
    const fieldsSource = readFileSync(join(here, 'listFilterFields.ts'), 'utf8');
    for (const container of ['toggleHideInMediaLibraryContainer', 'toggleHideRealWatchedContainer']) {
      expect(popupHtml, `popup.html has #${container}`).toContain(`id="${container}"`);
      expect(popupBootstrap, `bootstrap wires #${container}`).toContain(`getElementById('${container}')`);
    }
    expect(popupBootstrap).toContain("'已入资料库'");
    // 负锁（10-15 更名）：popup 旧串不得残留
    expect(popupBootstrap).not.toContain("'已入媒体库'");
    expect(popupBootstrap).toContain("'真实已看'");
    for (const label of ['隐藏资料库已入库的影片', '隐藏真实已看的影片']) {
      expect(fieldsSource).toContain(`label: '${label}'`);
      expect(popupBootstrap).toContain(`'${label}'`);
    }
    // 负锁（10-15 更名）：旧串不得残留（「隐藏真实已看的影片」不动）
    expect(fieldsSource).not.toContain('隐藏媒体库已入库的影片');
    expect(popupBootstrap).not.toContain('隐藏媒体库已入库的影片');
    expect(popupBootstrap).toContain("'显示资料库已入库的影片'");
    expect(popupBootstrap).not.toContain("'显示媒体库已入库的影片'");
    expect(popupBootstrap).toContain("'显示真实已看的影片'");
  });

  it('drops the unrecognized-actor toggle from the popup and keeps the more-filters link in the 番号过滤 title row (10-01-popup-more-filter / 10-05-popup-more-filter-title)', () => {
    // 删「无法识别」开关仅 popup 侧（3 处：容器/getElementById/createListEnhancementToggle 调用）；
    // dashboard 侧全部落点（listFilterFields / settings-enhancement.html / model / content）键与行为零改动
    const popupBootstrap = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'apps', 'popup', 'bootstrap.ts'),
      'utf8',
    );
    const popupHtml = readFileSync(
      join(here, '..', '..', '..', '..', '..', 'popup', 'popup.html'),
      'utf8',
    );
    // 1) 负锁：无法识别容器消失、接线消失
    expect(popupHtml).not.toContain('id="toggleHideUnrecognizedActorsContainer"');
    expect(popupBootstrap).not.toContain("getElementById('toggleHideUnrecognizedActorsContainer')");
    expect(popupBootstrap).not.toContain("'hideUnrecognizedActorsInList'");
    // 2) 「更多过滤」链接：存在 + 文案。10-05-popup-more-filter-title：原底部整行块（full-row more-row）
    //    下线、链接移进「番号过滤」section-title 右上角，故此处由正向锁翻为负向锁（结构正锁在
    //    tests/dom/popupMoreFiltersTitleLink.test.ts）；文案与 id 断言逐字保留。
    expect(popupHtml).toContain('id="moreFiltersLink"');
    expect(popupHtml).not.toContain('class="full-row more-row"');
    expect(popupHtml).not.toContain('more-row');
    expect(popupHtml).toContain('更多过滤 →');
    expect(popupBootstrap).toContain("getElementById('moreFiltersLink')");
    // 3) 深链目标 = enhancement-settings 的 list 子页 hash（内容过滤卡 ListTab）
    expect(popupBootstrap).toContain("'#tab-settings/enhancement-settings/list'");
  });

  it('blocks saving a filter rule whose date comparison requires a specified date (10-05-contentfilter-fields-fix 根因 A)', () => {
    // save() 校验：comparison=早于/晚于/精确匹配 且 exactDate 空 → warning toast 并阻止保存；
    // between 双端均空 = 无日期约束（关键词仍有效）允许保存——校验不得扩面。
    expect(pageSource).toContain('请输入指定日期');
    // 守卫结构锁：条件引用 range/comparison/exactDate 三要素
    expect(pageSource).toMatch(/needsExactDate/);
    expect(pageSource).toMatch(/!range\.exactDate/);
    // 位置锁：守卫在最终 onSave 保存调用之前
    const guardIdx = pageSource.indexOf('needsExactDate');
    const saveIdx = pageSource.indexOf('onSave({ ...draft');
    expect(guardIdx).toBeGreaterThan(-1);
    expect(saveIdx).toBeGreaterThan(guardIdx);
  });

  it('adds the field-availability note under the filter-rule fields selector (10-05-contentfilter-fields-fix, 机制锁)', () => {
    // 机制：位置 = 作用字段多选提示行（Ctrl/Shift 可多选）之后紧邻；
    // 样式 = 小灰字（复用 __section p 的 12px muted + __field-note 额外间距，既有规则零改）；
    // 串必含「列表卡片无」「仅作用于列表页」两锚词（M2 定稿备选版逐字入锁，锚词机制保留）。
    const hintIdx = pageSource.indexOf('按住 Ctrl/Shift 可多选');
    const noteIdx = pageSource.indexOf('enhancement-filter-rule-modal__field-note');
    expect(hintIdx).toBeGreaterThan(-1);
    expect(noteIdx).toBeGreaterThan(-1);
    expect(noteIdx - hintIdx).toBeGreaterThan(0);
    expect(noteIdx - hintIdx).toBeLessThan(400);
    const noteText = pageSource.slice(noteIdx, noteIdx + 400);
    expect(noteText).toContain('列表卡片无');
    expect(noteText).toContain('仅作用于列表页');
    expect(pageStyleSource).toContain('.enhancement-filter-rule-modal__field-note');
  });
});

describe('list 子页卡片调度优先级徽章（10-25-enhancement-priority-badge）', () => {
  const listCardPrioritySource = readFileSync(join(here, 'listCardPriority.ts'), 'utf8');

  it('ListTab 9 张有任务卡经映射模块传徽章，高清封面（无任务）不传', () => {
    expect(pageSource).toContain("import { getListCardPriority } from './listCardPriority'");
    for (const title of ['内容过滤', '点击增强', '视频预览', '演员水印', '演员穿透', '列表显示控制', '快捷操作', '资源标签', 'Emby/Jellyfin 入库显示']) {
      expect(pageSource, `缺 ${title} 卡徽章接线`).toContain(`priorityBadge={getListCardPriority('${title}')}`);
    }
    expect(pageSource).not.toContain("getListCardPriority('高清封面')");
  });

  it('卡壳渲染徽章 span + 映射模块含蓝图同步锁值', () => {
    expect(cardSource).toContain('enhancement-feature-priority');
    expect(cardSource).toContain('is-');
    expect(listCardPrioritySource).toContain("'list:observe:init': 'critical'");
    expect(listCardPrioritySource).toContain("'listEnhancement:init': 'high'");
    expect(listCardPrioritySource).toContain("'contentFilter:initialize': 'idle'");
    expect(listCardPrioritySource).toContain('getTaskLabelShort');
  });

  it('徽章样式走页面 token 且明暗双主题在位', () => {
    expect(pageStyleSource).toContain('.enhancement-feature-priority');
    expect(pageStyleSource).toContain('[data-theme="dark"]');
    expect(pageStyleSource).toContain('--priority-critical-bg');
    expect(pageStyleSource).toContain('var(--priority-idle-bg)');
  });
});

describe('功能卡「适用站点：」行（11-15-sites-label）', () => {
  const sharedSource = readFileSync(join(here, '_shared.tsx'), 'utf8');

  it('sites 行并入效果段（同容器同缩进），站点名胶囊化、括注保留小字，位于使用行之后', () => {
    expect(cardSource).toContain('sites?: string');
    expect(cardSource).toContain('<strong>适用站点：</strong>');
    // 修复对齐缺陷：不得再用独立段落类挂卡片根下（该 class 无横向内边距会贴卡片左缘）
    expect(cardSource).not.toContain('enhancement-feature-card__sites');
    const usageIdx = cardSource.indexOf('<strong>使用：</strong>');
    const sitesIdx = cardSource.indexOf('<strong>适用站点：</strong>');
    expect(usageIdx).toBeGreaterThanOrEqual(0);
    expect(sitesIdx).toBeGreaterThan(usageIdx);
    // 11-20：站点名走胶囊徽标渲染，行结构=标签+胶囊组+括注小字
    expect(cardSource).toContain('renderSiteCapsules');
    expect(cardSource).toContain('enhancement-sites-capsule');
    expect(cardSource).toContain('enhancement-sites-note');
    // 旧纯文本形态负锁：整串 meta.sites 直出已废弃
    expect(cardSource).not.toMatch(/<strong>适用站点：<\/strong>\{meta\.sites\}/);
    // 胶囊样式复用页面既有徽章 token（status-neutral 组），禁止新增 token/硬编码色
    expect(pageStyleSource).toContain('.enhancement-settings-react #enhancement-settings .enhancement-sites-capsule');
    expect(pageStyleSource).toContain('var(--status-neutral-bg)');
    expect(pageStyleSource).not.toMatch(/\.enhancement-sites-capsule[^}]*#[0-9a-fA-F]{3,6}/);
  });

  it('ENHANCEMENT_FEATURE_META 每个条目都带 sites（与条目数一致）', () => {
    // 条目键行（两空格缩进 `'xxx': {`）计数，避开 fallback 对象与多行条目形态
    const entryCount = (sharedSource.match(/^  '[^']+': \{/gm) || []).length;
    const sitesCount = (sharedSource.match(/sites: '/g) || []).length;
    expect(entryCount).toBe(50);
    expect(sitesCount).toBe(entryCount);
  });

  it('多站点与特殊口径逐字锁定（依据接线核实表）', () => {
    expect(sharedSource).toContain("'去除原站广告': { icon: '🚫', status: '可用', tone: 'available', sites: 'JavDB + JavBus + MissAV' },");
    expect(sharedSource).toContain("sites: 'JavDB + JavBus + MissAV'");
    expect(sharedSource).toContain("sites: 'JavDB + JavBus（详情页原生磁链工具）'");
    expect(sharedSource).toContain("sites: '不适用（已弃用）'");
    expect(sharedSource).toContain("sites: 'JavDB（各镜像线路）'");
  });
});
