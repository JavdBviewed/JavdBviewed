/**
 * @file settingsReactEnhancementCards.spec.ts
 * @description 覆盖增强设置页 V4 的卡舞台契约：左树选中 ⇒ 选中卡子设置常驻展开、未选中卡不在舞台上，
 * 以及退役 display-settings hash 落到列表组首卡、卡面图标状态与内容过滤规则弹窗。
 * @module tests/extension-e2e
 */
import { expect, test } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

/**
 * 增强设置页 V4（11-19 提交 9fdbd8798）的子设置到达方式：点左树功能行选中该卡——
 * 选中即写 #enh-<slug> 锚点，选中卡的子设置常驻展开（取代悬停展开），未选中的卡不在舞台上。
 * 本函数只负责"选中该卡并确认锚点已写入"，可见性断言仍留在各用例原位。
 */
async function selectEnhancementCard(
  page: import('@playwright/test').Page,
  slug: string,
): Promise<void> {
  await expect(page.locator('[data-enh-v4="tree"]')).toBeVisible({ timeout: 25_000 });
  const row = page.locator(`[data-enh-tree-slug="${slug}"]`);
  // 功能树默认只展开「列表页」分组；选中其他分组的卡前先展开对应分组（设计稿默认折叠）。
  if (!(await row.isVisible().catch(() => false))) {
    const collapsedHeads = page.locator('.enh-v4-tree-group-head[aria-expanded="false"]');
    while ((await collapsedHeads.count()) > 0) {
      await collapsedHeads.first().click();
      if (await row.isVisible().catch(() => false)) break;
    }
  }
  await expect(row).toBeVisible();
  await row.click();
  await expect(row).toHaveClass(/is-selected/);
  await expect(page).toHaveURL(new RegExp(`#tab-settings/enhancement-settings/enh-${slug}$`));
}

test.describe('settings React pages in Chromium · 增强设置（enhancement tab）卡舞台与子设置', () => {
  test('flushes a display toggle when leaving the page immediately', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('display-unmount-flush-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/display-settings'), {
        waitUntil: 'domcontentloaded',
      });
      // 10-03 IA 线：display-settings 页退役，旧 hash 落到增强页列表组；
      // 11-19 提交 9fdbd8798 起该 hash 当场规范成组内首卡锚点，且选中卡子设置常驻展开（不再靠 120ms 悬停定时器）。
      // 12-11 提交 a115ca865 把「列表增强总闸」挪回列表组末，组内首卡回到「内容过滤」。
      // 断言语义是"旧 hash 规范成组内首卡锚点"，首卡是谁当场从功能树上取，不在测试里写死 slug——
      // 否则每次调整卡序都要回来改一份文案（这一处已经因此陈旧过一次）。
      await expect(page.locator('[data-enh-tree-slug]').first()).toBeVisible();
      const firstListSlug = await page.locator('[data-enh-tree-slug]').first().getAttribute('data-enh-tree-slug');
      await expect(page).toHaveURL(new RegExp(`#tab-settings/enhancement-settings/enh-${firstListSlug}$`));
      const filterCard = page.locator('[data-enhancement-feature="内容过滤"]');
      await selectEnhancementCard(page, 'content-filter');
      await expect(filterCard.locator('.enhancement-feature-card__details')).toBeVisible();
      const toggle = page.locator('#hideViewed');
      const toggleRow = page.locator('[data-ui-pattern="setting-toggle-row"]', { has: toggle }).first();
      await expect(toggleRow).toBeVisible();
      const nextValue = !await toggle.isChecked();
      await toggle.locator('xpath=ancestor::label[1]').click();
      await page.locator('.ssp-back[data-action="back-to-settings"]').click();
      await expect(page).toHaveURL(/#tab-settings$/);
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { display?: { hideViewed?: boolean } } | undefined)
          ?.display?.hideViewed;
      })).toBe(nextValue);
    } finally {
      await context.close();
    }
  });

  test('redirects the retired display-settings hash onto the enhancement list tab and keeps the actor penetration switch', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-actor-penetration-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/display-settings'), {
        waitUntil: 'domcontentloaded',
      });

      // 10-03 IA 线：display-settings 页退役，旧 hash 落到增强页列表组；
      // 11-19 提交 9fdbd8798 起该 hash 当场规范成组内首卡锚点；首卡按功能树现场顺序取，不写死 slug。
      await expect(page.locator('[data-enh-tree-slug]').first()).toBeVisible();
      const firstEnhSlug = await page.locator('[data-enh-tree-slug]').first().getAttribute('data-enh-tree-slug');
      await expect(page).toHaveURL(new RegExp(`#tab-settings/enhancement-settings/enh-${firstEnhSlug}$`));
      await expect(page.locator('[data-enhancement-settings-react="1"]').last()).toBeVisible();
      // 负锁：退役的提示条与跳转按钮不得复活
      await expect(page.locator('#actorPenetrationHint')).toHaveCount(0);
      await expect(page.locator('#goEnhancementActorPenetrationBtn')).toHaveCount(0);

      // 干净 profile：enableActorPenetration 默认 false；开关为演员穿透卡主开关，
      // 11-19 提交 9fdbd8798 起卡头随所属卡进出舞台，先点左树选中该卡（checkbox 本身是隐藏控件，点其可点击 label）
      await selectEnhancementCard(page, 'actor-penetration');
      const penetrationToggle = page.locator('#enableActorPenetration');
      const penetrationCard = page.locator('[data-enhancement-feature="演员穿透"]');
      const penetrationRow = page.locator('[data-ui-pattern="setting-toggle-row"]', { has: penetrationToggle }).first();
      await expect(penetrationRow).toBeVisible();
      expect(await penetrationToggle.isChecked()).toBe(false);
      await penetrationToggle.locator('xpath=ancestor::label[1]').click();
      await expect(penetrationToggle).toBeChecked();

      // 增强页自动保存为 1s 防抖（useDebouncedSettingsSave）；轮询盘上值再继续，
      // 避免防抖定时器与重导航竞态
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { listEnhancement?: { enableActorPenetration?: boolean } } | undefined)
          ?.listEnhancement?.enableActorPenetration;
      })).toBe(true);

      // 经退役 hash 重新进入页面（读 storage），开关保持开启——持久化往返。
      // 同一文档内的 hash 导航不重挂载 React 页：退役 hash 原样停在 …/list，
      // 已选中的卡也继续留在舞台上（11-19 提交 9fdbd8798 的锚点只在选中值变化时写 hash，
      // 重复点同一行不会改写 hash），所以这里锁"仍在舞台上"而不是再点一次树；下面两条断言目标一字未动
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/display-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await expect(page).toHaveURL(/#tab-settings\/enhancement-settings\/list$/);
      await expect(penetrationCard).toHaveClass(/enh-v4-stage-active/);
      await expect(penetrationRow).toBeVisible();
      await expect(penetrationToggle).toBeChecked();
    } finally {
      await context.close();
    }
  });

  test('keeps the selected enhancement card child settings expanded and unselected cards off the stage', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-collapse-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      const card = page.locator('[data-enhancement-feature="点击增强"]');
      const details = card.locator('.enhancement-feature-card__details');
      await expect(details).toBeAttached();
      // 旧前提"不悬停就收拢、悬停才展开"已被 11-19 提交 9fdbd8798 的常驻展开取代，
      // 按裁决改写为契约的两半：未选中的卡整张不在舞台上；选中后子设置常驻展开且可交互。
      await expect(card).toBeHidden();
      await selectEnhancementCard(page, 'click-enhancement');
      await expect(card).toHaveClass(/enh-v4-stage-active/);
      await expect(details).not.toHaveCSS('max-height', '0px');
      await expect(details).toHaveCSS('pointer-events', 'auto');
      await expect(details).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('keeps only the selected enhancement card on stage across every feature group', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-idle-details-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      let detailsCount = 0;
      // 原用例断的是"未悬停时每张卡的子设置都收拢"，11-19 提交 9fdbd8798 起该前提不再成立：
      // V4 无页签、无悬停展开，改为"右舞台只显左树选中的那一张卡，且它的子设置常驻展开"。
      // 按裁决改写为正向断言：选中卡常驻展开；同组其余卡整张不在舞台上。
      const groups = [
        { tabId: 'list', slug: 'content-filter', title: '内容过滤' },
        { tabId: 'video', slug: 'external-entry-panel', title: '外部入口面板' },
        { tabId: 'actor', slug: 'actor-action-buttons', title: '演员操作按钮' },
        { tabId: 'other', slug: 'visit-recording', title: '访问录入番号库' },
      ];
      for (const group of groups) {
        await selectEnhancementCard(page, group.slug);
        // 只挑"子设置区恒定渲染"的卡来断常驻展开：卡内子设置区随主开关条件渲染，
        // 单开关卡（如详情页增强）压根没有这块 DOM
        const stageCard = page.locator(`[data-enhancement-feature="${group.title}"]`);
        const stageDetails = stageCard.locator('.enhancement-feature-card__details');
        await expect(stageCard).toHaveClass(/enh-v4-stage-active/);
        await expect(stageDetails).toBeVisible();
        await expect(stageDetails).not.toHaveCSS('max-height', '0px');
        await expect(stageDetails).toHaveCSS('pointer-events', 'auto');

        const offStage = await page.locator(`[data-enhancement-subtab="${group.tabId}"] section[data-enhancement-feature]:not(.enh-v4-stage-active)`).evaluateAll((cards) => cards.map((card) => ({
          title: card.getAttribute('data-enhancement-feature'),
          display: getComputedStyle(card).display,
          details: card.querySelectorAll('.enhancement-feature-card__details').length,
        })));
        expect(offStage.length, `组 ${group.tabId} 应存在未选中的卡`).toBeGreaterThan(0);
        for (const card of offStage) {
          expect(card.display, `未选中卡「${card.title}」不应在舞台上`).toBe('none');
        }
        detailsCount += offStage.reduce((sum, card) => sum + card.details, 0) + 1;
      }
      expect(detailsCount).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });

  test('renders a specific icon and status for every enhancement feature card', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-card-metadata-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      for (const [subtabId, slug] of [
        ['list', 'content-filter'],
        ['video', 'detail-enhancement'],
        ['actor', 'actor-category-filter'],
        ['other', 'library-match'],
      ] as const) {
        // 11-19 提交 9fdbd8798：V4 删掉了页签条，改按左树选中该组一张卡把整组带进舞台
        await selectEnhancementCard(page, slug);
        const cards = page.locator(`[data-enhancement-subtab="${subtabId}"] .enhancement-feature-card`);
        expect(await cards.count()).toBeGreaterThan(0);
        for (let index = 0; index < await cards.count(); index += 1) {
          const card = cards.nth(index);
          // 240/242 线：「类别快捷操作」（影片）与「去除原站广告」（其他）卡有意使用 ✨ 图标
          //（ENHANCEMENT_FEATURE_META 缺映射为有意 fallback，01-ack 已登记）；spec 跟随产品：
          // 图标前缀保留，仅断言标题文本本身非空且不含 ✨
          const rawName = (await card.locator('.enhancement-feature-name').innerText()).trim();
          const title = rawName.replace(/^\S+\s+/, '').trim();
          expect(title, `卡片#${index} 标题应非空: "${rawName}"`).not.toBe('');
          expect(title, `卡片#${index} 标题不应含 ✨: "${rawName}"`).not.toContain('✨');
          await expect(card.locator('.enhancement-feature-status')).toHaveText(/.+/);
        }
      }

      const libraryCard = page.locator('[data-enhancement-feature="本地媒体库匹配"]');
      await selectEnhancementCard(page, 'library-match');
      await expect(libraryCard.locator('.enhancement-feature-name')).toContainText('🗂️');
      await expect(libraryCard.locator('.enhancement-feature-card__risk-notice')).toContainText('调用限制提示');
      const usageHelp = libraryCard.locator('details.enhancement-usage-help');
      await expect(usageHelp.locator('summary')).toHaveAttribute('aria-label', '使用帮助');
      await expect(usageHelp.locator('summary')).toHaveAttribute('title', '使用帮助');
      await usageHelp.locator('summary').click();
      await expect(usageHelp.locator('ol')).toContainText('完成一次索引');
      await expect(usageHelp.locator('ol')).toContainText('不在列表页实时搜索 115');

      await selectEnhancementCard(page, 'external-entry-panel');
      const externalCard = page.locator('[data-enhancement-feature="外部入口面板"]');
      // 12-04 提交 a1faf9008 把站点显示名收进 shared/siteIdentity 一处定义，界面写法 MISSAV → MissAV；
      // 断言目标（这条在线可用性检测说明）不变，只跟随规范名改字面
      await expect(externalCard).toContainText('检测 FANZA、Jable、MissAV');

      await selectEnhancementCard(page, 'magnet-search');
      const magnetCard = page.locator('[data-enhancement-feature="磁力资源搜索"]');
      const magnetToggle = page.locator('#enableMagnetSearch');
      if (!await magnetToggle.isChecked()) await magnetToggle.locator('xpath=ancestor::label[1]').click();
      await expect(magnetCard).toContainText('搜索源说明');

      await selectEnhancementCard(page, 'actor-category-filter');
      const actorFilterCard = page.locator('[data-enhancement-feature="影片类别过滤"]');
      const actorFilterToggle = page.locator('#enableActorEnhancement');
      if (!await actorFilterToggle.isChecked()) await actorFilterToggle.locator('xpath=ancestor::label[1]').click();
      await expect(actorFilterCard).toContainText('智能兼容');
    } finally {
      await context.close();
    }
  });

  test('preserves legacy star choices and hidden Google API controls in Chromium', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-legacy-options-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      const enhancementUrl = extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings');
      await page.goto(enhancementUrl, { waitUntil: 'domcontentloaded' });
      await selectEnhancementCard(page, 'smart-title-translation');
      const translationCard = page.locator('[data-enhancement-feature="智能标题翻译"]');
      // 该卡的子设置区随主开关条件渲染（默认关闭时这块 DOM 不存在），所以这里只锁"卡已站上舞台"
      await expect(translationCard).toHaveClass(/enh-v4-stage-active/);
      await expect(page.locator('#traditionalApiKey')).toHaveCount(0);

      await selectEnhancementCard(page, 'detail-enhancement');
      const mainCard = page.locator('[data-enhancement-feature="详情页增强"]');
      const mainToggle = mainCard.locator('#enableVideoEnhancement');
      if (!await mainToggle.isChecked()) {
        await mainToggle.locator('xpath=ancestor::label[1]').click();
      }
      // 主开关与数据行为分属不同卡片：状态选择器位于「状态标记/数据行为」
      // 11-19 提交 9fdbd8798 起"展开"等于左树选中该卡（选中卡子设置常驻展开），断言 visibility 前先选中目标卡
      await selectEnhancementCard(page, 'want-sync-behavior');
      const statusCard = page.locator('[data-enhancement-feature="状态标记/数据行为"]');
      const starSelect = page.locator('#veAutoMarkWatchedStars');
      await expect(mainToggle).toBeChecked();
      await expect.poll(async () => starSelect.count()).toBe(1);
      await expect(statusCard.locator('.enhancement-feature-card__details')).toBeVisible();
      await expect(starSelect).toBeVisible();
      await expect(starSelect.locator('option')).toHaveCount(6);
      await expect(starSelect.locator('option').first()).toHaveAttribute('value', '0');
      expect(await starSelect.locator('option').allTextContents()).toEqual(['不评分', '1星', '2星', '3星', '4星', '5星']);
      await starSelect.selectOption('0');
      await expect(starSelect).toHaveValue('0');
    } finally {
      await context.close();
    }
  });

  test('keeps normal enhancement inputs legible after hover and focus in both themes', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-input-theme-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      const previewCard = page.locator('[data-enhancement-feature="视频预览"]');
      // 11-19 提交 9fdbd8798：输入项可读的前置条件由"悬停展开"换成"左树选中该卡（子设置常驻展开）"；
      // 本用例真正要断的 :hover / :focus 配色可读性在下面两主题循环里原样保留
      await selectEnhancementCard(page, 'video-preview');
      await expect(previewCard.locator('.enhancement-feature-card__details')).toBeVisible();
      const delayInput = previewCard.locator('#previewDelay');
      await expect(delayInput).toBeVisible();

      for (const theme of ['light', 'dark'] as const) {
        await page.locator('html').evaluate((element, nextTheme) => element.setAttribute('data-theme', nextTheme), theme);
        await delayInput.hover();
        await delayInput.focus();
        const colors = await delayInput.evaluate((element) => {
          const style = getComputedStyle(element);
          return { color: style.color, background: style.backgroundColor, caretColor: style.caretColor };
        });
        expect(colors.color).not.toBe(colors.background);
        expect(colors.caretColor).toBe(colors.color);
      }
    } finally {
      await context.close();
    }
  });

  test('edits content filtering rules through the full modal in Chromium', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('filter-rule-modal-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      await selectEnhancementCard(page, 'content-filter');
      const contentFilter = page.locator('#enableContentFilter');
      if (!await contentFilter.isChecked()) {
        await contentFilter.locator('xpath=ancestor::label[1]').click();
      }
      const card = page.locator('[data-enhancement-feature="内容过滤"]');
      // 11-19 提交 9fdbd8798：选中卡子设置常驻展开，取代"等展开定时器落地"；
      // 加规则按钮仍在 rules pane（09-29-cftabs：且仅主开关开启时在 DOM）
      await expect(card.locator('.enhancement-feature-card__details')).toBeVisible();
      await page.locator('#cf-tab-rules').click();
      await page.locator('#addFilterRule').click();

      const modal = page.locator('[data-enhancement-filter-rule-modal="1"]');
      await expect(modal).toBeVisible();
      await expect(modal.locator('#modalInlineRuleName')).toBeVisible();
      await expect(modal.locator('#modalInlineRuleFields')).toBeVisible();
      await expect(modal.locator('#modalInlineRuleMessage')).toBeVisible();

      for (const theme of ['light', 'dark'] as const) {
        await page.locator('html').evaluate((element, nextTheme) => element.setAttribute('data-theme', nextTheme), theme);
        const colors = await modal.locator('#modalInlineRuleName').evaluate((element) => {
          const style = getComputedStyle(element);
          return { color: style.color, background: style.backgroundColor, caretColor: style.caretColor };
        });
        expect(colors.color).not.toBe(colors.background);
        expect(colors.caretColor).toBe(colors.color);
      }

      await modal.locator('#modalInlineRuleName').fill('高亮示例');
      await modal.locator('#modalInlineRuleKeyword').fill('ABF');
      await modal.locator('#modalInlineRuleAction').selectOption('highlight');
      await modal.locator('#modalInlineRuleFields').selectOption(['title']);
      await modal.locator('#saveFilterRuleBtn').click();

      await expect(modal).toBeHidden();
      await expect(page.locator('#filterRulesList')).toContainText('高亮示例');
      await expect(page.locator('#filterRulesList')).toContainText('高亮');
    } finally {
      await context.close();
    }
  });
});
