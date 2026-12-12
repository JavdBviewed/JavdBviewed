/**
 * @file capturePopupShots.spec.ts
 * @description 工具栏弹窗（popup）实采：真跑 MV3 扩展、打开 chrome-extension://<id>/popup/popup.html，
 *   按 430px 视口整页抓真实界面图，供 JavdBviewed-UI 设计稿对照。默认不跑（门禁零耗时），
 *   需要时 JAVDB_CAPTURE_POPUP=1 显式开启。
 * @module tests/extension-e2e
 *
 * 三条硬约束（与 captureDesignShots / captureContentScriptShots 同一套）：
 * 1. 不碰产品代码：前置数据只走 chrome.storage.local 直写（seedExtensionStorage），
 *    不新增消息、不改渲染路径；
 * 2. 不出网：整场只放行 chrome-extension:// 与 127.0.0.1/localhost，其余 http(s) 一律 abort；
 * 3. 脱敏：账号一律 demo@example.test，服务器/站点一律 example.test，图里不可能混进真实凭据。
 *
 * popup 真实结构（读 apps/extension/src/popup/popup.html + apps/popup/bootstrap.ts 得出）：
 * 顶栏（品牌 + 版本号 + 站点状态标签 + 主题切换/说明/管理面板/手动锁定）
 * → 番号过滤六开关 / 演员过滤三开关 → 预览视频音量 → 列表显示控制。
 * 它没有账号区块、也没有下拉菜单，所以「已登录」这张只能靠种入账号类设置 + 开关终态来出；
 * 菜单那张在这套 UI 里不存在，用例会实测后跳过并说明。
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

/** popup 自身宽度由 popup.css 钉死在 430px；视口同宽，整页图右边才不会留白条。 */
const VIEWPORT = { width: 430, height: 900 } as const;
/** 出图倍率 2（Retina，与既有设计稿实采同口径）：渐变/阴影/圆角边缘靠它才看得清。 */
const DEVICE_SCALE_FACTOR = 2;

const OUT_DIR = path.resolve(
  process.env.JAVDB_CAPTURE_POPUP_OUT
    ?? path.join(process.cwd(), '..', 'JavdBviewed-UI', 'pen', 'images', 'ext-capture'),
);

const CAPTURE_ENABLED = process.env.JAVDB_CAPTURE_POPUP === '1';

/** 压平动画与滚动条抖动（只注入样式，不改产品代码）。 */
const FREEZE_CSS = `
  html { scroll-behavior: auto !important; }
  ::-webkit-scrollbar { width: 0 !important; height: 0 !important; }
  *, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    caret-color: transparent !important;
  }
  #toast-container, .toast-container, .toast { display: none !important; }
`;

/** 九个开关按钮：番号过滤 6 + 演员过滤 3，bootstrap 在 DOMContentLoaded 后逐个注入。 */
const EXPECTED_TOGGLE_COUNT = 9;

/**
 * 默认态种子：浅色、所有过滤开关关、音量 20%（出厂值）、列表 4 列 100% 宽。
 * 不带任何账号/云设备信息 —— 这就是「刚装好、未登录」的样子。
 */
function seedDefaultStorage(): Record<string, unknown> {
  return {
    theme_preference: 'light',
    settings: {
      theme: 'light',
      display: {
        hideViewed: false,
        hideBrowsed: false,
        hideVR: false,
        hideWant: false,
        hideInMediaLibrary: false,
        hideRealWatched: false,
      },
      listEnhancement: {
        enabled: true,
        hideBlacklistedActorsInList: false,
        hideNonFavoritedActorsInList: false,
        hideSubscribedActorsInList: false,
        previewVolume: 0.2,
        listDisplayControl: {
          enabled: true,
          columnCount: 4,
          containerWidth: 100,
          enableContainerExpansion: false,
        },
      },
      privacy: { privateMode: { enabled: false } },
    },
  };
}

/**
 * 「已登录 / 设备已纳管」态种子。
 *
 * 实情说明：v3.0 的 settings 类型里没有 cloud 账号字段，popup 里也没有账号区块
 * （popup.html 全量 128 行，只有顶栏 + 两组过滤开关 + 音量 + 列表显示控制）。
 * 所以这里按工单要求的形状写入一份**占位**云账号信息（demo@example.test / 示例设备），
 * 页面本身不消费它；这张图真实可见的差异只来自「日常在用设备」的那几个真实状态：
 * 过滤开关若干开启、音量 80%、列表 5 列 120% 宽、私密模式开（顶栏多一枚手动锁定按钮）。
 */
function seedLoggedInStorage(): Record<string, unknown> {
  const now = Date.now();
  return {
    theme_preference: 'light',
    settings: {
      theme: 'light',
      // 占位：产品当前无此字段，写进去只为记录「按工单要求种过账号信息」，页面不读。
      cloud: {
        enabled: true,
        accountEmail: 'demo@example.test',
        displayName: '示例用户',
        serverUrl: 'https://cloud.example.test',
        accountId: 'example-account-0001',
        deviceName: '示例工作站',
        deviceId: 'example-device-0001',
        deviceManaged: true,
        lastLoginAt: now - 2 * 60 * 60 * 1000,
      },
      display: {
        hideViewed: true,
        hideBrowsed: false,
        hideVR: true,
        hideWant: false,
        hideInMediaLibrary: true,
        hideRealWatched: false,
      },
      listEnhancement: {
        enabled: true,
        hideBlacklistedActorsInList: true,
        hideNonFavoritedActorsInList: false,
        hideSubscribedActorsInList: true,
        previewVolume: 0.8,
        listDisplayControl: {
          enabled: true,
          columnCount: 5,
          containerWidth: 120,
          enableContainerExpansion: false,
        },
      },
      // 私密模式开：popup 顶栏那枚手动锁定按钮只有这个条件下才出现（bootstrap initPopupLockButton）。
      privacy: { privateMode: { enabled: true, requirePassword: false, passwordHash: '', passwordSalt: '' } },
    },
  };
}

/** 深色主题种子：主题走 theme_preference（bootstrap 读它并写 data-theme），settings.theme 同步一份。 */
function seedDarkStorage(): Record<string, unknown> {
  const base = seedDefaultStorage() as { settings: Record<string, unknown> };
  return {
    theme_preference: 'dark',
    settings: { ...base.settings, theme: 'dark' },
  };
}

async function describePng(filePath: string): Promise<string> {
  const [buffer, stat] = await Promise.all([fs.readFile(filePath), fs.stat(filePath)]);
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return `${filePath}\t${width}x${height}\t${stat.size} bytes`;
}

/** popup 页就绪判据：九个开关都注入了、版本号写上了、标题 logo 拿到 chrome-extension:// 地址。 */
async function waitPopupReady(page: Page): Promise<void> {
  await expect(page.locator('#panel')).toBeVisible({ timeout: 30_000 });
  await expect.poll(
    async () => page.locator('.toggle-button').count(),
    { timeout: 30_000 },
  ).toBe(EXPECTED_TOGGLE_COUNT);
  await expect(page.locator('#versionTag')).toContainText(/^v\d/, { timeout: 30_000 });
  await expect(page.locator('#titleLogo')).toHaveAttribute('src', /^chrome-extension:\/\//, { timeout: 15_000 });
  await expect(page.locator('#volumeValue')).toContainText('%', { timeout: 15_000 });
}

/** 出图 + 量尺寸 + 记现场证据（开关落位、状态、关键区块包围盒）。 */
async function capturePopup(page: Page, filePath: string): Promise<string> {
  // popup 是「内容多高就多高」的小窗，不是仪表盘那种长页：先把视口高度收到内容高度，
  // 再 fullPage 抓，图里才不会拖着几百像素的空白条（宽度仍是 430）。
  const naturalHeight = await page.evaluate(
    () => Math.ceil(document.body.getBoundingClientRect().height),
  );
  if (naturalHeight > 200 && Math.abs(naturalHeight - VIEWPORT.height) > 24) {
    await page.setViewportSize({ width: VIEWPORT.width, height: naturalHeight });
    await page.waitForTimeout(200);
  }

  await page.evaluate(async () => {
    await (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready;
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  await page.waitForTimeout(300);

  const evidence = await page.evaluate(() => {
    const toggles = Array.from(document.querySelectorAll<HTMLElement>('.toggle-button'));
    const box = (selector: string): string => {
      const el = document.querySelector(selector);
      if (!el) return '0x0';
      const rect = el.getBoundingClientRect();
      return `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    };
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      version: document.querySelector('#versionTag')?.textContent?.trim() ?? '',
      siteStatusVisible: (document.querySelector<HTMLElement>('#site-status-tag')?.style.display ?? 'none') !== 'none',
      lockBtnVisible: (() => {
        const el = document.querySelector<HTMLElement>('#popup-lock-btn');
        return el ? getComputedStyle(el).display !== 'none' : false;
      })(),
      toggleCount: toggles.length,
      toggleOn: toggles.filter((el) => el.classList.contains('active')).length,
      toggleLabels: toggles.map((el) => el.textContent?.trim() ?? '').join('|'),
      volume: document.querySelector('#volumeValue')?.textContent?.trim() ?? '',
      columns: (document.querySelector('#columnCountInput') as HTMLInputElement | null)?.value ?? '',
      containerWidth: document.querySelector('#containerWidthValue')?.textContent?.trim() ?? '',
      // 有没有下拉/菜单：popup 里若真存在，这里会非 0，出图时就能对上「菜单那张」到底能不能拍。
      menuCount: document.querySelectorAll(
        '#panel [role="menu"], #panel .dropdown-menu, #panel .menu-panel, #panel details, '
        + '#panel [aria-haspopup="menu"], #panel [aria-expanded]',
      ).length,
      heroBox: box('.popup-hero'),
      gridBox: box('.main-grid'),
      scrollHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight,
    };
  });

  await page.screenshot({
    path: filePath,
    fullPage: true,
    animations: 'disabled',
    caret: 'hide',
    scale: 'device',
  });

  const size = await describePng(filePath);
  return `${size}\ttheme=${evidence.theme} version=${evidence.version}`
    + ` siteStatus=${evidence.siteStatusVisible} lockBtn=${evidence.lockBtnVisible}`
    + ` toggles=${evidence.toggleCount}/${evidence.toggleOn}on volume=${evidence.volume}`
    + ` columns=${evidence.columns} width=${evidence.containerWidth}`
    + ` hero=${evidence.heroBox} grid=${evidence.gridBox}`
    + ` scrollH=${evidence.scrollHeight} viewportH=${evidence.viewportHeight}`
    + ` menuNodes=${evidence.menuCount}`
    + ` labels=${evidence.toggleLabels}`;
}

test.describe('设计稿实采 · 工具栏弹窗（popup）真实界面截图', () => {
  test.skip(
    !CAPTURE_ENABLED,
    'popup 实采用例：需要 JAVDB_CAPTURE_POPUP=1 显式开启，默认不进门禁',
  );

  test('captures popup default / logged-in / dark states', async ({}, testInfo) => {
    test.setTimeout(240_000);
    await fs.mkdir(OUT_DIR, { recursive: true });

    const harnessOptions = resolveExtensionHarnessOptions(
      {
        ...process.env,
        JAVDB_EXTENSION_USE_CHROME_DATA: '0',
        JAVDB_EXTENSION_PROFILE: testInfo.outputPath('popup-capture-profile'),
      },
      process.cwd(),
    );
    const context: BrowserContext = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      extraArgs: [`--force-device-scale-factor=${DEVICE_SCALE_FACTOR}`, '--hide-scrollbars', '--no-proxy-server'],
      contextOptions: { viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR },
    });

    const report: string[] = [];
    try {
      // 只放行回环；任何真实外站请求直接 abort（chrome-extension:// 不是 http(s)，不受这条影响）。
      await context.route(/^https?:\/\//, async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
          await route.continue();
          return;
        }
        await route.abort();
      });

      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const popupUrl = extensionPageUrl(extensionId, 'popup/popup.html');

      const page = await context.newPage();
      await page.setViewportSize(VIEWPORT);
      await page.emulateMedia({ reducedMotion: 'reduce' });

      const reload = async (): Promise<void> => {
        await page.goto(popupUrl, { waitUntil: 'domcontentloaded' });
        await page.bringToFront();
        await waitPopupReady(page);
      };

      // 1. 默认态：未登录、无未读、出厂设置
      await seedExtensionStorage(context, seedDefaultStorage());
      await reload();
      report.push(await capturePopup(page, path.join(OUT_DIR, 'popup-default.png')));

      // 2. 已登录 / 设备已纳管态（占位云账号 + 日常在用的开关终态）
      await seedExtensionStorage(context, seedLoggedInStorage());
      await reload();
      report.push(await capturePopup(page, path.join(OUT_DIR, 'popup-logged-in.png')));

      // 3. 菜单态：这套 popup 有没有下拉/更多菜单？
      //    「更多过滤 →」是跳仪表盘的深链，「管理面板」是直接开页，主题切换是单按钮开关，
      //    说明按钮是 window.open 外部文档 —— 都不是菜单。实测 DOM 里菜单节点数量后如实回报。
      const menuNodes = await page.locator(
        '#panel [role="menu"], #panel .dropdown-menu, #panel .menu-panel, #panel details, '
        + '#panel [aria-haspopup="menu"], #panel [aria-expanded]',
      ).count();
      let menuNote: string;
      if (menuNodes === 0) {
        menuNote = 'popup 无下拉/更多菜单（menuNodes=0）：更多过滤是深链、管理面板直接开页、主题切换是单按钮 → 跳过 popup-menu-open.png';
      } else {
        await page.locator('#panel [role="menu"], #panel [aria-haspopup="menu"]').first().click();
        await page.waitForTimeout(400);
        report.push(await capturePopup(page, path.join(OUT_DIR, 'popup-menu-open.png')));
        menuNote = `popup 存在菜单节点 ${menuNodes} 个，已点开并出图`;
      }

      // 4. 深色主题默认态
      await seedExtensionStorage(context, seedDarkStorage());
      await reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark', { timeout: 15_000 });
      report.push(await capturePopup(page, path.join(OUT_DIR, 'popup-dark.png')));

      console.log(`\n[capturePopupShots] 出图目录：${OUT_DIR}`);
      report.forEach((line) => console.log(`[capturePopupShots] ${line}`));
      console.log(`[capturePopupShots] 菜单：${menuNote}`);
    } finally {
      await context.close();
    }
  });
});
