/**
 * @file drive115AccountGateCloud.spec.ts
 * @description 115 账号级请求闸门 · 扩展已连 Cloud（本机假 Cloud 闸门）E2E（test-matrix K-05/K-06/K-07）
 * @module tests/extension-e2e
 *
 * 覆盖：
 * - K-05：Cloud 冷却为权威时扩展设置页显示冷却、触发入口禁用、任何许可申请被拒且零 115 HTTP；
 *         清空本地闸门状态（模拟另一上下文/设备）后仍由 Cloud 冷却拦住。
 * - 扩展命中 770004：通过 Cloud 租约上报 report(code=770004)，Cloud 记冷却，本地同步显示。
 * - 本地离线冷却经 MERGE 上报 Cloud 保守合并（不缩短已有冷却）。
 * 假 Cloud 只实现闸门 4 接口的契约子集；完整鉴权/间隔/预算语义由 Cloud Go 测试覆盖。
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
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
  seedFakeCloudConnection,
  sendGateReserveFromPage,
  startFake115,
  startFakeCloudGate,
  type RecordedRequest,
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

function parsedBodies(requests: RecordedRequest[], pathSuffix: string): Record<string, any>[] {
  return requests
    .filter((item) => item.path.endsWith(pathSuffix))
    .map((item) => {
      try {
        return JSON.parse(item.body || '{}') as Record<string, any>;
      } catch {
        return {};
      }
    });
}

async function seedCloudGateScenario(
  page: Page,
  input: { apiBaseUrl: string; cloudBaseUrl: string },
): Promise<void> {
  await seedDrive115GateSettings(page, { apiBaseUrl: input.apiBaseUrl, uid: TEST_UID });
  await seedFakeCloudConnection(page, { baseUrl: input.cloudBaseUrl });
}

test('已连 Cloud 且 Cloud 冷却：扩展零 115 请求，清空本地后仍被 Cloud 阻止', async ({}, testInfo) => {
  test.setTimeout(150_000);
  const fake115 = await startFake115();
  const fakeCloud = await startFakeCloudGate({ initialCooldownMs: 30 * 60 * 1000 });
  const cloudCooldownUntil = fakeCloud.cooldownUntil;
  const harness = harnessFor(testInfo, 'profile-gate-cloud-cooldown');
  let context: BrowserContext | null = null;
  try {
    context = await launch(harness);
    const page = await openDashboardHome(context);
    await seedCloudGateScenario(page, { apiBaseUrl: fake115.url, cloudBaseUrl: fakeCloud.url });
    await clearDrive115GateStorage(page);
    await openDrive115AccountGateSettings(page, context);

    // Cloud 冷却 → 设置页显示冷却、入口禁用
    const cooldownBar = page.locator('#drive115AccountGateCooldown');
    await expect(cooldownBar).toHaveAttribute('data-drive115-gate-cooldown', '1', { timeout: 25_000 });
    await expect(cooldownBar).toContainText('115 账号请求冷却中');
    await expect(cooldownBar).toContainText('770004 访问上限');
    await expect(page.locator('#drive115V2ValidateToken')).toBeDisabled();
    await expect(page.locator('#drive115IndexMediaLibrary')).toBeDisabled();
    await expect.poll(() => fakeCloud.count('/status'), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

    // 任何桶的许可申请都被 Cloud 拒绝，且扩展不发 115 请求
    for (const bucket of ['account-meta', 'media-scan', 'file-ops']) {
      const reserve = await sendGateReserveFromPage(page, { bucket, accountKey: ACCOUNT_KEY });
      expect(reserve.success).toBe(true);
      expect(reserve.decision?.allowed).toBe(false);
      expect(reserve.decision?.reason).toBe('770004-cooldown');
      expect(reserve.decision?.source).toBe('cloud');
    }
    await expect.poll(() => fakeCloud.count('/reserve'), { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
    expect(fake115.count()).toBe(0);

    // K-06：冷却态设置页截图（已连 Cloud 形态）
    await cooldownBar.scrollIntoViewIfNeeded();
    const shotPath = testInfo.outputPath('drive115-account-gate-cloud-cooldown.png');
    await page.screenshot({ path: shotPath, fullPage: true });
    console.log(`[E2E] 115 闸门冷却截图（已连 Cloud）：${shotPath}`);

    // 模拟另一上下文/设备：本地没有闸门状态，重新打开设置页时仍由 Cloud 状态恢复冷却
    await clearDrive115GateStorage(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#drive115V2ValidateToken')).toBeVisible({ timeout: 25_000 });
    await expect(cooldownBar).toHaveAttribute('data-drive115-gate-cooldown', '1', { timeout: 25_000 });
    await expect(page.locator('#drive115IndexMediaLibrary')).toBeDisabled();
    const gate = await readDrive115GateStorage(page);
    expect(gate?.accounts?.[ACCOUNT_KEY]?.cooldownUntil ?? 0).toBeGreaterThan(Date.now() + 20 * 60 * 1000);
    const reserveAfterReload = await sendGateReserveFromPage(page, { bucket: 'media-scan', accountKey: ACCOUNT_KEY });
    expect(reserveAfterReload.decision?.allowed).toBe(false);
    expect(reserveAfterReload.decision?.reason).toBe('770004-cooldown');
    expect(fake115.count()).toBe(0);
    expect(fakeCloud.cooldownUntil).toBe(cloudCooldownUntil);
  } finally {
    await context?.close();
    await fakeCloud.close();
    await fake115.close();
  }
});

test('扩展命中 770004：经 Cloud 租约上报 report(code=770004)，Cloud 记冷却且另一上下文被阻止', async ({}, testInfo) => {
  test.setTimeout(150_000);
  const fake115 = await startFake115({
    '/open/user/info': {
      status: 200,
      body: { state: false, code: 770004, message: '达到当前访问上限', data: null },
    },
  });
  const fakeCloud = await startFakeCloudGate();
  const harness = harnessFor(testInfo, 'profile-gate-cloud-report');
  let context: BrowserContext | null = null;
  try {
    context = await launch(harness);
    const page = await openDashboardHome(context);
    await seedCloudGateScenario(page, { apiBaseUrl: fake115.url, cloudBaseUrl: fakeCloud.url });
    await clearDrive115GateStorage(page);
    await openDrive115AccountGateSettings(page, context);

    // 前置：Cloud 无冷却，入口可用
    await expect(page.locator('#drive115AccountGateCooldown')).toHaveCount(0);
    await expect(page.locator('#drive115V2ValidateToken')).toBeEnabled();

    await page.locator('#drive115V2ValidateToken').click();

    const cooldownBar = page.locator('#drive115AccountGateCooldown');
    await expect(cooldownBar).toHaveAttribute('data-drive115-gate-cooldown', '1', { timeout: 25_000 });
    await expect(page.locator('#drive115V2ValidateToken')).toBeDisabled();
    await expect(page.locator('#drive115IndexMediaLibrary')).toBeDisabled();
    expect(fake115.count('/open/user/info')).toBe(1);

    // 扩展把 770004 上报给 Cloud（用 Cloud 授予的租约），Cloud 记冷却
    await expect.poll(() => fakeCloud.cooldownUntil, { timeout: 15_000 }).toBeGreaterThan(Date.now() + 55 * 60 * 1000);
    expect(fakeCloud.cooldownStreak).toBe(1);
    const reports = parsedBodies(fakeCloud.requests, '/report');
    const reported = reports.find((body) => body.accountKey === ACCOUNT_KEY && body.bucket === 'account-meta');
    expect(reported).toBeTruthy();
    expect(reported!.ok).toBe(false);
    expect(String(reported!.code)).toBe('770004');
    expect(String(reported!.leaseId)).toMatch(/^fake-cloud-lease-/);

    // 本地也持久化了同一冷却
    const localGate = await readDrive115GateStorage(page);
    expect(localGate?.accounts?.[ACCOUNT_KEY]?.cooldownUntil ?? 0).toBeGreaterThan(Date.now() + 55 * 60 * 1000);
    expect(localGate?.accounts?.[ACCOUNT_KEY]?.cooldownStreak).toBe(1);

    // 另一上下文/设备（清空本地）重新打开：Cloud 冷却仍阻止，且不再触达 115
    await clearDrive115GateStorage(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#drive115V2ValidateToken')).toBeVisible({ timeout: 25_000 });
    await expect(cooldownBar).toHaveAttribute('data-drive115-gate-cooldown', '1', { timeout: 25_000 });
    const reserve = await sendGateReserveFromPage(page, { bucket: 'media-scan', accountKey: ACCOUNT_KEY });
    expect(reserve.decision?.allowed).toBe(false);
    expect(reserve.decision?.reason).toBe('770004-cooldown');
    expect(fake115.count()).toBe(1);
  } finally {
    await context?.close();
    await fakeCloud.close();
    await fake115.close();
  }
});

test('离线本地冷却经 MERGE 上报 Cloud：保守合并取更长冷却，不被更短状态覆盖', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const fake115 = await startFake115();
  const cloudInitialCooldownMs = 10 * 60 * 1000;
  const fakeCloud = await startFakeCloudGate({ initialCooldownMs: cloudInitialCooldownMs });
  const harness = harnessFor(testInfo, 'profile-gate-cloud-merge');
  let context: BrowserContext | null = null;
  try {
    context = await launch(harness);
    const page = await openDashboardHome(context);
    await seedCloudGateScenario(page, { apiBaseUrl: fake115.url, cloudBaseUrl: fakeCloud.url });
    // 本地离线期间记下的更长冷却（60min，streak 2）
    const localCooldownUntil = Date.now() + 60 * 60 * 1000;
    await seedDrive115GateState(page, {
      accountKey: ACCOUNT_KEY,
      cooldownUntil: localCooldownUntil,
      cooldownStreak: 2,
      cooldownReason: '770004',
    });
    await openDrive115AccountGateSettings(page, context);
    await expect(page.locator('#drive115AccountGateCooldown')).toHaveAttribute('data-drive115-gate-cooldown', '1', { timeout: 25_000 });

    // 触发一次显式 MERGE（把本地状态的保守结果推给 Cloud）
    const mergeResponse = await page.evaluate((payload) => new Promise((resolve) => {
      chrome.runtime.sendMessage({
        type: 'DRIVE115_GATE_MERGE',
        accountKey: payload.accountKey,
        state: {
          cooldownUntil: payload.cooldownUntil,
          cooldownStreak: 2,
          cooldownReason: '770004',
        },
      }, (response) => resolve(response));
    }), { accountKey: ACCOUNT_KEY, cooldownUntil: localCooldownUntil });
    expect((mergeResponse as { success?: boolean })?.success).toBe(true);

    await expect.poll(() => fakeCloud.cooldownUntil, { timeout: 15_000 }).toBeGreaterThan(localCooldownUntil - 5000);
    expect(fakeCloud.cooldownStreak).toBeGreaterThanOrEqual(2);
    const merges = parsedBodies(fakeCloud.requests, '/merge');
    const pushed = merges.find((body) => body.accountKey === ACCOUNT_KEY && body.state && typeof body.state.cooldownUntil === 'number');
    expect(pushed).toBeTruthy();
    expect(pushed!.state.cooldownUntil).toBeGreaterThan(localCooldownUntil - 5000);

    // 再推一个更短的状态：Cloud 与本地都不得缩短已有冷却
    const shorter = Date.now() + 60 * 1000;
    const shorterResponse = await page.evaluate((payload) => new Promise((resolve) => {
      chrome.runtime.sendMessage({
        type: 'DRIVE115_GATE_MERGE',
        accountKey: payload.accountKey,
        state: { cooldownUntil: payload.cooldownUntil, cooldownStreak: 1, cooldownReason: '770004' },
      }, (response) => resolve(response));
    }), { accountKey: ACCOUNT_KEY, cooldownUntil: shorter });
    expect((shorterResponse as { success?: boolean })?.success).toBe(true);
    await page.waitForTimeout(500);
    expect(fakeCloud.cooldownUntil).toBeGreaterThan(localCooldownUntil - 5000);
    const localAfter = await readDrive115GateStorage(page);
    expect(localAfter?.accounts?.[ACCOUNT_KEY]?.cooldownUntil ?? 0).toBeGreaterThan(localCooldownUntil - 5000);
    expect(fake115.count()).toBe(0);
  } finally {
    await context?.close();
    await fakeCloud.close();
    await fake115.close();
  }
});
