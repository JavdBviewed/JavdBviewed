/**
 * @file drive115AccountGate.spec.ts
 * @description 115 账号级请求闸门 · 扩展独立运行（无 Cloud）E2E（test-matrix K-04/K-06/K-07）
 * @module tests/extension-e2e
 *
 * 覆盖：
 * - K-04：假 115 返回 770004 → 设置页显示冷却、触发入口禁用、后续请求零 115 HTTP；
 *         刷新页面与重启浏览器上下文（同一 profile）后冷却仍在（chrome.storage.local 持久化）。
 * - 半开探测（离线单体）：冷却到期只允许一次探测，成功后清除冷却；再命中 770004 按 ×2 延长。
 * - K-06：冷却态设置页截图（无 Cloud 形态）。
 * 不依赖真实 115 网络：v2ApiBaseUrl 指向本机假 115。
 */
import { expect, test, type BrowserContext } from '@playwright/test';
import {
  launchExtensionContext,
  resolveExtensionHarnessOptions,
} from '../../scripts/extensionHarness';
import {
  clearDrive115GateStorage,
  drive115AccountKey,
  openDashboardHome,
  openDrive115AccountGateSettings,
  readDrive115GateStorage,
  seedDrive115GateSettings,
  seedDrive115GateState,
  sendGateReserveFromPage,
  startFake115,
} from './helpers/drive115Gate';

const TEST_UID = '12345';
const ACCOUNT_KEY = drive115AccountKey(TEST_UID);

function harnessFor(testInfo: { outputPath: (name: string) => string }, profileName: string) {
  return resolveExtensionHarnessOptions({
    ...process.env,
    JAVDB_EXTENSION_USE_CHROME_DATA: '0',
    JAVDB_EXTENSION_PROFILE: testInfo.outputPath(profileName),
  }, process.cwd());
}

function launch(harness: ReturnType<typeof resolveExtensionHarnessOptions>) {
  return launchExtensionContext(harness, {
    headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
    channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
  });
}

test('独立运行 770004：设置页显示冷却并禁用触发入口，后续请求零 HTTP，刷新与重启上下文后冷却仍在', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const fake115 = await startFake115({
    '/open/user/info': {
      status: 200,
      body: { state: false, code: 770004, message: '达到当前访问上限', data: null },
    },
  });
  const harness = harnessFor(testInfo, 'profile-gate-standalone');
  let context: BrowserContext | null = null;
  try {
    context = await launch(harness);
    const page = await openDashboardHome(context);
    await seedDrive115GateSettings(page, { apiBaseUrl: fake115.url, uid: TEST_UID });
    await clearDrive115GateStorage(page);
    await openDrive115AccountGateSettings(page, context);

    // 前置：无冷却，触发入口可用（证明后续禁用来自冷却而不是其它原因）
    await expect(page.locator('#drive115AccountGateCooldown')).toHaveCount(0);
    await expect(page.locator('#drive115V2ValidateToken')).toBeEnabled();
    await expect(page.locator('#drive115IndexMediaLibrary')).toBeEnabled();

    // 触发一次真实 115 请求：假 115 返回 770004（state:false + 数字码）
    await page.locator('#drive115V2ValidateToken').click();

    const cooldownBar = page.locator('#drive115AccountGateCooldown');
    await expect(cooldownBar).toBeVisible({ timeout: 25_000 });
    await expect(cooldownBar).toHaveAttribute('data-drive115-gate-cooldown', '1');
    const cooldownText = await cooldownBar.innerText();
    expect(cooldownText).toContain('115 账号请求冷却中');
    expect(cooldownText).toContain('770004 访问上限');
    expect(cooldownText).toContain('剩余');
    expect(cooldownText).toContain('期间不会自动重试 115 请求');

    // 冷却期间触发 115 请求的入口全部禁用（验证/手动刷新/立即索引/选择目录/添加片库）
    await expect(page.locator('#drive115V2ValidateToken')).toBeDisabled();
    await expect(page.locator('#drive115V2ManualRefresh')).toBeDisabled();
    await expect(page.locator('#drive115IndexMediaLibrary')).toBeDisabled();
    await expect(page.locator('#drive115ChooseDownloadDir')).toBeDisabled();
    await expect(page.locator('#drive115AddMediaLibraryRoot')).toBeDisabled();

    // 假 115 只收到那次 /open/user/info 请求
    expect(fake115.count()).toBe(1);
    expect(fake115.count('/open/user/info')).toBe(1);

    // 闸门状态持久化：cooldownUntil ≈ now+60min、streak=1、原因 770004
    const seededAt = Date.now();
    const gate = await readDrive115GateStorage(page);
    const account = gate?.accounts?.[ACCOUNT_KEY];
    expect(account).toBeTruthy();
    expect(account!.cooldownStreak).toBe(1);
    expect(account!.cooldownReason).toBe('770004');
    expect(account!.cooldownUntil).toBeGreaterThan(seededAt + 55 * 60 * 1000);
    expect(account!.cooldownUntil).toBeLessThan(seededAt + 65 * 60 * 1000);

    // 后续所有桶的许可申请都被同一账号冷却拒绝（跨桶共享），且不再产生任何 115 请求
    for (const bucket of ['account-meta', 'file-ops', 'media-scan', 'download-playback']) {
      const reserve = await sendGateReserveFromPage(page, { bucket, accountKey: ACCOUNT_KEY });
      expect(reserve.success).toBe(true);
      expect(reserve.decision?.allowed).toBe(false);
      expect(reserve.decision?.reason).toBe('770004-cooldown');
      expect(reserve.decision?.retryAt).toBe(account!.cooldownUntil);
    }
    expect(fake115.count()).toBe(1);

    // K-06：冷却态设置页截图（无 Cloud 形态）
    await cooldownBar.scrollIntoViewIfNeeded();
    const shotPath = testInfo.outputPath('drive115-account-gate-standalone-cooldown.png');
    await page.screenshot({ path: shotPath, fullPage: true });
    console.log(`[E2E] 115 闸门冷却截图（无 Cloud）：${shotPath}`);

    // 刷新页面：冷却条仍在、入口仍禁用、零新增 115 请求
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#drive115V2ValidateToken')).toBeVisible({ timeout: 25_000 });
    await expect(page.locator('#drive115AccountGateCooldown')).toHaveAttribute('data-drive115-gate-cooldown', '1', { timeout: 25_000 });
    await expect(page.locator('#drive115IndexMediaLibrary')).toBeDisabled();
    expect(fake115.count()).toBe(1);

    // 重启浏览器上下文（同一 profile）：chrome.storage.local 持久化的冷却仍生效
    await context.close();
    context = await launch(harness);
    const restartedPage = await context.newPage();
    await openDrive115AccountGateSettings(restartedPage, context);
    await expect(restartedPage.locator('#drive115AccountGateCooldown')).toHaveAttribute('data-drive115-gate-cooldown', '1', { timeout: 25_000 });
    await expect(restartedPage.locator('#drive115V2ValidateToken')).toBeDisabled();
    await expect(restartedPage.locator('#drive115IndexMediaLibrary')).toBeDisabled();
    const gateAfterRestart = await readDrive115GateStorage(restartedPage);
    expect(gateAfterRestart?.accounts?.[ACCOUNT_KEY]?.cooldownUntil).toBe(account!.cooldownUntil);
    const reserveAfterRestart = await sendGateReserveFromPage(restartedPage, { bucket: 'media-scan', accountKey: ACCOUNT_KEY });
    expect(reserveAfterRestart.decision?.allowed).toBe(false);
    expect(reserveAfterRestart.decision?.reason).toBe('770004-cooldown');
    expect(fake115.count()).toBe(1);
  } finally {
    await context?.close();
    await fake115.close();
  }
});

test('独立运行半开探测：冷却到期后成功探测一次即清除冷却，恢复入口', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const fake115 = await startFake115();
  const harness = harnessFor(testInfo, 'profile-gate-half-open');
  let context: BrowserContext | null = null;
  try {
    context = await launch(harness);
    const page = await openDashboardHome(context);
    await seedDrive115GateSettings(page, { apiBaseUrl: fake115.url, uid: TEST_UID });
    // 已到期但尚未确认恢复的冷却状态（half-open）
    await seedDrive115GateState(page, {
      accountKey: ACCOUNT_KEY,
      cooldownUntil: Date.now() - 1000,
      cooldownStreak: 1,
      cooldownReason: '770004',
    });
    await openDrive115AccountGateSettings(page, context);

    const cooldownBar = page.locator('#drive115AccountGateCooldown');
    await expect(cooldownBar).toBeVisible({ timeout: 25_000 });
    await expect(cooldownBar).toHaveAttribute('data-drive115-gate-cooldown', '0');
    await expect(cooldownBar).toContainText('等待下一次请求确认恢复');
    // 冷却到期后允许手动发起一次探测：入口恢复可用
    await expect(page.locator('#drive115V2ValidateToken')).toBeEnabled();

    await page.locator('#drive115V2ValidateToken').click();
    await expect(cooldownBar).toHaveCount(0, { timeout: 25_000 });
    await expect.poll(async () => {
      const gate = await readDrive115GateStorage(page);
      const account = gate?.accounts?.[ACCOUNT_KEY];
      return account ? { cooldownUntil: account.cooldownUntil, cooldownStreak: account.cooldownStreak } : null;
    }, { timeout: 15_000 }).toEqual({ cooldownUntil: 0, cooldownStreak: 0 });
    expect(fake115.count('/open/user/info')).toBe(1);
    await expect(page.locator('#drive115V2ValidateToken')).toBeEnabled();
  } finally {
    await context?.close();
    await fake115.close();
  }
});

test('独立运行半开探测再次命中 770004：冷却按 ×2 延长（120 分钟）且 streak 递增', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const fake115 = await startFake115({
    '/open/user/info': {
      status: 200,
      body: { state: false, code: '770004', message: '访问上限' },
    },
  });
  const harness = harnessFor(testInfo, 'profile-gate-probe-again');
  let context: BrowserContext | null = null;
  try {
    context = await launch(harness);
    const page = await openDashboardHome(context);
    await seedDrive115GateSettings(page, { apiBaseUrl: fake115.url, uid: TEST_UID });
    await seedDrive115GateState(page, {
      accountKey: ACCOUNT_KEY,
      cooldownUntil: Date.now() - 1000,
      cooldownStreak: 1,
      cooldownReason: '770004',
    });
    await openDrive115AccountGateSettings(page, context);

    const cooldownBar = page.locator('#drive115AccountGateCooldown');
    await expect(cooldownBar).toHaveAttribute('data-drive115-gate-cooldown', '0', { timeout: 25_000 });
    await page.locator('#drive115V2ValidateToken').click();

    await expect(cooldownBar).toHaveAttribute('data-drive115-gate-cooldown', '1', { timeout: 25_000 });
    await expect(cooldownBar).toContainText('115 账号请求冷却中');
    await expect(page.locator('#drive115IndexMediaLibrary')).toBeDisabled();

    const checkedAt = Date.now();
    const gate = await readDrive115GateStorage(page);
    const account = gate?.accounts?.[ACCOUNT_KEY];
    expect(account?.cooldownStreak).toBe(2);
    expect(account?.cooldownReason).toBe('770004');
    // 60min × 2^(2-1) = 120min
    expect(account!.cooldownUntil).toBeGreaterThan(checkedAt + 115 * 60 * 1000);
    expect(account!.cooldownUntil).toBeLessThan(checkedAt + 125 * 60 * 1000);
    expect(fake115.count('/open/user/info')).toBe(1);

    const reserve = await sendGateReserveFromPage(page, { bucket: 'account-meta', accountKey: ACCOUNT_KEY });
    expect(reserve.decision?.allowed).toBe(false);
    expect(reserve.decision?.reason).toBe('770004-cooldown');
    expect(fake115.count()).toBe(1);
  } finally {
    await context?.close();
    await fake115.close();
  }
});
