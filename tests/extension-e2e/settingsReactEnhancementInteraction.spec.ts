/**
 * @file settingsReactEnhancementInteraction.spec.ts
 * @description 覆盖增强设置页卡内交互与调度中心入口：悬停/聚焦的视觉反馈、遗留列表项反馈、
 * 卡片重建与编排控件、演员页上次应用标签的恢复，以及设置搜索定位嵌套控件。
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

async function setChunkSafeSettings(page: import('@playwright/test').Page, settings: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (nextSettings) => {
    const all = await chrome.storage.local.get(null);
    const staleKeys = Object.keys(all).filter((key) =>
      key === '__chunks_meta__:settings' || key.startsWith('__chunk__:settings::'),
    );
    if (staleKeys.length > 0) await chrome.storage.local.remove(staleKeys);
    await chrome.storage.local.set({ settings: nextSettings });
  }, settings);
}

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

test.describe('settings React pages in Chromium · 增强设置（enhancement tab）卡内交互与调度中心', () => {
  test('keeps card and toggle hover feedback on the interaction-heavy settings pages', async ({}, testInfo) => {
    // 这条要过四个设置页、每页都要等 CSS 过渡走完再读一次样式；12-08 加了"先选中内容过滤卡"这一步后，
    // 慢机器上会顶到 90 秒默认上限——那是整条被掐断，不是断言失败。只放宽这条的超时，判据一字未改。
    test.setTimeout(300_000);
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('hover-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();

      for (const pageId of ['enhancement-settings', 'webdav-settings', 'sync-settings', 'log-settings']) {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#tab-settings/${pageId}`), {
          waitUntil: 'domcontentloaded',
        });
        // 防御性复位：same-document hash 导航不会中断上一页进行中的平滑滚动
        //（app 侧已在 navigation.ts 复位，这里再兜底一次），避免 hover 目标
        // 被顶出视口或被固定顶栏遮挡导致反馈断言失败。
        await page.evaluate(() => {
          const de = document.documentElement;
          const previous = de.style.scrollBehavior;
          de.style.scrollBehavior = 'auto';
          window.scrollTo(0, 0);
          de.style.scrollBehavior = previous;
        });
        await page.mouse.move(0, 0);
        const section = page.locator('[data-ui-pattern="setting-section"]').first();
        await expect(section).toBeVisible();
        const cardTransform = await section.evaluate((element) => getComputedStyle(element).transform);
        await section.hover({ timeout: 10_000 });
        // 这里断的是 CSS 过渡走完之后的样式，不是"指针落下即生效"：卡片带 duration-200 的 transform 过渡，
        // 同文档 hash 导航后残留的平滑滚动又会在读数前把目标顶离指针位，固定 sleep + 一次性读数实测会假红。
        // 轮询里重新悬停只为把指针按回目标，判据一字未改（离开预悬停值）；上限 5s，不会拖成静默等待。
        await expect.poll(async () => {
          await section.hover();
          return section.evaluate((element) => getComputedStyle(element).transform);
        }, { timeout: 5_000, intervals: [150] }).not.toBe(cardTransform);

        if (pageId === 'enhancement-settings') {
          // 12-08：增强设置页是"单卡舞台"，只有选中的卡在舞台上，其余卡 display:none。
          // 这段验的是"卡内 body 行也能拿到 hover 反馈"，所以先选中内容过滤那张卡（与真人同路径），
          // 不再依赖"它恰好是树里第一张、默认选中"。断言目标与判据不变。
          // 用显式超时点左树：locator.click() 不给超时会一直等到整条用例超时，
          // 那样只能看到"210 秒被掐断"，看不到是哪一步卡住（12-08 实测）。
          const treeRow = page.locator('[data-enh-tree-slug="content-filter"]').first();
          await treeRow.scrollIntoViewIfNeeded({ timeout: 10_000 });
          await treeRow.click({ timeout: 15_000 });
          await expect(treeRow).toHaveClass(/is-selected/, { timeout: 15_000 });
          // 卡片页（10-03 IA 线）：主开关提升至卡头、卡细节默认折叠，旧口径的 (0,0) 离卡采样点
          // 与卡 120ms 展开 / 180-420ms 收起定时器竞态（01-ack L432 探针双证）。
          // 改用卡内 body 行（宽度 ≥100）做确定性 hover 目标，卡头做干净预 hover 点，
          // 全程鼠标不离卡。
          const contentFilterCard = page.locator('[data-enhancement-feature="内容过滤"]');
          await contentFilterCard.hover({ timeout: 10_000 });
          await expect(contentFilterCard).toHaveAttribute('data-expanded', '1');
          const bodyRow = page.locator('[data-ui-pattern="setting-toggle-row"]', {
            has: page.locator('#hideViewed'),
          }).first();
          await expect(bodyRow).toBeVisible();
          const bodyBox = await bodyRow.boundingBox();
          expect(bodyBox, 'body 行应有可测盒子').not.toBeNull();
          expect(bodyBox!.width, 'body 行应为宽确定性目标').toBeGreaterThanOrEqual(100);
          // 卡头必须从**当前在舞台上的那张卡**取：section 是进页面时的第一张（总闸卡），
          // 选中内容过滤之后它已被舞台隐藏（display:none），再对它悬停一定超时。
          const cardHeader = contentFilterCard.locator('.enhancement-feature-card__header').first();
          await cardHeader.hover({ timeout: 10_000 });
          const rowBackground = await bodyRow.evaluate((element) => getComputedStyle(element).backgroundColor);
          // 同上：行背景带 duration-200 过渡，断的是过渡走完后的颜色；重新悬停只为把指针按回行上
          await expect.poll(async () => {
            await bodyRow.hover();
            return bodyRow.evaluate((element) => getComputedStyle(element).backgroundColor);
          }, { timeout: 5_000, intervals: [150] }).not.toBe(rowBackground);
        } else {
          // webdav/sync/log 无卡片展开定时器，保持原离卡 (0,0) 复位口径
          const toggleRow = page.locator('[data-ui-pattern="setting-toggle-row"]').first();
          await expect(toggleRow).toBeVisible();
          await page.mouse.move(0, 0);
          const rowBackground = await toggleRow.evaluate((element) => getComputedStyle(element).backgroundColor);
          // 同上：这条实测最脆弱（原等待只有 80ms，且前一轮 hash 导航的滚动还没落定）
          await expect.poll(async () => {
            await toggleRow.hover();
            return toggleRow.evaluate((element) => getComputedStyle(element).backgroundColor);
          }, { timeout: 5_000, intervals: [150] }).not.toBe(rowBackground);
        }
      }
    } finally {
      await context.close();
    }
  });

  test('keeps legacy list-item hover feedback on migrated settings pages', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('item-hover-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();

      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await expect(page.locator('.si-page')).toBeVisible();
      await setChunkSafeSettings(page, {
        userExperience: { enableContentFilter: true },
        contentFilter: {
          enabled: true,
          keywordRules: [{
            id: 'hover-check',
            name: 'hover-check',
            keyword: 'hover-check',
            action: 'hide',
            enabled: true,
            fields: ['title'],
          }],
        },
      });

      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/search-engine-settings'), {
        waitUntil: 'domcontentloaded',
      });
      const engineRow = page.locator('#search-engine-list [data-engine-id]').first();
      await expect(engineRow).toBeVisible();
      await page.mouse.move(0, 0);
      const engineBefore = await engineRow.evaluate((element) => getComputedStyle(element).transform);
      await engineRow.hover();
      await page.waitForTimeout(250);
      expect(await engineRow.evaluate((element) => getComputedStyle(element).transform)).not.toBe(engineBefore);

      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await page.mouse.move(0, 0);
      const filterToggle = page.locator('#enableContentFilter');
      await expect(filterToggle).toHaveCount(1);
      await expect(filterToggle).toBeChecked();
      const filterCard = page.locator('[data-enhancement-feature="内容过滤"]');
      // 11-19 提交 9fdbd8798：到达子设置改为点左树选中该卡（选中卡子设置常驻展开，取代 120ms 悬停展开定时器）；
      // 规则行仍在 rules pane（09-29-cftabs：默认激活 pane 为 numeric），选中后切 pane 再断言
      await selectEnhancementCard(page, 'content-filter');
      await expect(filterCard.locator('.enhancement-feature-card__details')).toBeVisible();
      await page.locator('#cf-tab-rules').click();
      const rule = page.locator('#filterRulesList > div').first();
      await expect(rule).toBeVisible();
      const ruleBefore = await rule.evaluate((element) => getComputedStyle(element).backgroundColor);
      // 同上：规则行 hover 背景带 duration-200 过渡，断的是过渡走完后的颜色，判据未改
      await expect.poll(async () => {
        await rule.hover();
        return rule.evaluate((element) => getComputedStyle(element).backgroundColor);
      }, { timeout: 5_000, intervals: [150] }).not.toBe(ruleBefore);

    } finally {
      await context.close();
    }
  });

  test('recreates enhancement cards, status markers, and orchestration controls in React', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-interaction-profile'),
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

      await expect(page.locator('.ssp-page[data-enhancement-settings-react="1"]')).toBeVisible();
      // 11-20-banner-merge：info 横幅已并入 BETA 高亮横幅，页头只剩一条含 GitHub Issues 链接的 Beta 提示。
      const betaNotice = page.locator('#enhancement-settings .settings-highlight-notice');
      await expect(betaNotice).toBeVisible();
      await expect(betaNotice.locator('a[href="https://github.com/JavdBviewed/JavdBviewed/issues"]')).toBeVisible();
      await expect(page.locator('#enhancement-settings .enhancement-notice')).toHaveCount(0);
      const previewCard = page.locator('[data-enhancement-feature="视频预览"]');
      // 11-19 提交 9fdbd8798：卡只有被左树选中才站上舞台，先按契约选中再断言卡头
      await selectEnhancementCard(page, 'video-preview');
      await expect(previewCard.locator('.enhancement-feature-status.available')).toHaveText('可用');
      await expect(previewCard.locator('.enhancement-feature-card__master')).toBeVisible();

      await selectEnhancementCard(page, 'library-match');
      const libraryCard = page.locator('[data-enhancement-feature="本地媒体库匹配"]');
      const help = libraryCard.locator('.enhancement-feature-card__help');
      await expect(help).toBeAttached();
      await expect(help.locator('.enhancement-feature-card__help-trigger')).toBeVisible();
      await expect(help.locator('.enhancement-feature-card__help-trigger i.fa-question-circle')).toBeVisible();
      await help.locator('.enhancement-feature-card__help-trigger').click();
      await expect(help).toHaveAttribute('open', '');
      await expect(help.locator('.enhancement-feature-card__help-popover')).toContainText('先在 115 设置中配置媒体库根目录');
      await selectEnhancementCard(page, 'video-preview');

      const previewConfig = page.locator('#listVideoPreviewConfig');
      const previewDetails = previewCard.locator('.enhancement-feature-card__details');
      await expect(previewConfig).toBeAttached();
      // 原口径是"不悬停则 max-height 归零、悬停才展开"，11-19 提交 9fdbd8798 的常驻展开已把它取代：
      // 选中卡的子设置常驻展开，未选中的卡整张不在舞台上。断言目标仍是"这段子设置可读"，只是换成契约的两半。
      await expect(previewDetails).not.toHaveCSS('max-height', '0px');
      await expect(previewDetails).toBeVisible();
      await expect(page.locator('[data-enhancement-feature="点击增强"]')).toBeHidden();

      const orchestratorButton = page.locator('#showOrchestratorBtn');
      await expect(orchestratorButton).toBeVisible();
      await orchestratorButton.click();
      await expect(page.locator('#orchestratorModal')).toBeVisible();
      // 11-19 提交 9fdbd8798 的调度中心页面化：遗留关闭钮在内嵌态隐藏，唯一返回入口是「← 返回增强设置」
      await page.locator('#backFromOrchestratorBtn').click();
      await expect(page.locator('#orchestratorModal')).not.toBeVisible();

      const videoPreviewToggle = page.locator('#enableVideoPreview');
      await expect(videoPreviewToggle).toBeChecked();
      await previewCard.locator('.enhancement-feature-card__master > [data-ui-pattern] > label').click();
      await expect(videoPreviewToggle).not.toBeChecked();
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { listEnhancement?: { enableVideoPreview?: boolean } } | undefined)
          ?.listEnhancement?.enableVideoPreview;
      })).toBe(false);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('#enableVideoPreview')).not.toBeChecked();
    } finally {
      await context.close();
    }
  });

  test('restores library matching and last actor filters from the legacy enhancement page', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-legacy-state-profile'),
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

      // 先完成 dashboard 初始化，再预置“已有配置”；避免页面加载中的默认读取与拟真配置写入竞态。
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await expect(page.locator('.si-page')).toBeVisible();
      await setChunkSafeSettings(page, {
            libraryMatchStatus: {
              enabled: true,
              sources: { drive115: true, emby: true },
            },
            userExperience: {
              enableActorEnhancement: true,
            },
            actorEnhancement: {
              enabled: true,
              autoApplyTags: true,
            },
      });
      await page.evaluate(async () => {
        await chrome.storage.local.set({ lastAppliedActorTags: 's,d' });
      });
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { libraryMatchStatus?: { enabled?: boolean } } | undefined)
          ?.libraryMatchStatus?.enabled;
      })).toBe(true);
      await page.goto(enhancementUrl, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('[data-enhancement-settings-react="1"]').last()).toBeVisible();
      await page.waitForTimeout(800);

      await selectEnhancementCard(page, 'library-match');
      const libraryMatchToggle = page.locator('#enableLibraryMatchStatus').last();
      await expect(libraryMatchToggle).toBeChecked();

      await selectEnhancementCard(page, 'actor-category-filter');
      const actorFilterCard = page.locator('[data-enhancement-feature="影片类别过滤"]');
      // 原口径靠 reveal-card 事件顶替悬停把卡展开，11-19 提交 9fdbd8798 起选中卡子设置常驻展开：
      // 点左树选中就是到达方式，下面断言的记录区可读性一字未动
      await expect(actorFilterCard.locator('.enhancement-feature-card__details')).toBeVisible();
      await expect(page.locator('#lastAppliedTagsDisplay')).toBeVisible();
      await expect(page.locator('#appliedTagsContainer')).toContainText('单体作品');
      await expect(page.locator('#appliedTagsContainer')).toContainText('含磁链');

      await page.locator('#clearLastAppliedTags').click();
      await expect(page.locator('#appliedTagsContainer')).toHaveText('暂无记录');
      await expect.poll(async () => page.evaluate(async () => (
        await chrome.storage.local.get('lastAppliedActorTags')
      ).lastAppliedActorTags)).toBe('');
    } finally {
      await context.close();
    }
  });

  test('reveals and highlights the owning React card when settings search targets a nested enhancement control', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-search-highlight-profile'),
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
      await page.evaluate(() => {
        sessionStorage.setItem('jdb:settingsSearch:target', JSON.stringify({
          hash: '#tab-settings/enhancement-settings',
          targetSelector: '#previewDelay',
          title: '预览延迟时间',
        }));
      });
      await page.goto(enhancementUrl, { waitUntil: 'domcontentloaded' });

      const previewCard = page.locator('[data-enhancement-feature="视频预览"]');
      await expect(previewCard).toHaveAttribute('data-expanded', '1');
      await expect(previewCard).toHaveClass(/jdb-settings-search-highlight/);
      await expect(previewCard.locator('#previewDelay')).toBeVisible();

      // 11-19 提交 9fdbd8798：V4 删掉了顶部页签条，换组改走左树选中目标卡（锚点同义）
      await selectEnhancementCard(page, 'external-entry-panel');
      const externalEntryToggle = page.locator('[data-enhancement-feature="外部入口面板"] input#veEnableExternalEntryPanel');
      if (!await externalEntryToggle.isChecked()) await externalEntryToggle.locator('xpath=ancestor::label[1]').click();
      await expect(page.locator('[data-settings-search-target="online-availability-site:fanza"]')).toBeAttached();
      await selectEnhancementCard(page, 'video-preview');
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetPageMaxConcurrentRequests"]')).toHaveCount(0);
      await selectEnhancementCard(page, 'magnet-search');
      const magnetToggle = page.locator('[data-enhancement-feature="磁力资源搜索"] input#enableMagnetSearch');
      if (!await magnetToggle.isChecked()) await magnetToggle.locator('xpath=ancestor::label[1]').click();
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetPageMaxConcurrentRequests"]')).toHaveAttribute('max', '8');
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetBgGlobalMaxConcurrent"]')).toHaveAttribute('max', '16');
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetBgPerHostMaxConcurrent"]')).toHaveAttribute('max', '4');
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetBgPerHostRateLimitPerMin"]')).toHaveAttribute('max', '120');
    } finally {
      await context.close();
    }
  });
});
