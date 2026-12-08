/**
 * @file mediaStateDiagPanel.spec.ts
 * @description 真浏览器：媒体库页与番号库页上「这条为什么没算已看」点一次真的出结论、卡法不同文案不同、两页说法同源
 * @module tests/extension-e2e
 *
 * 现场全用假数据：一台 .invalid 保留域的合成媒体服务器 + 本机资料库名单 + 一条番号库记录。
 * 取证入口只读，整场不发一个对外请求（路由一律掐掉）。断言只看文字与属性，不截图不读像素。
 *
 * 四种卡法共用一个页面：每次点击都是当场重读存储，所以换场景只改存储、不刷新页面。
 *
 * 第二条用例（12-08）验番号库页那一处：落点在番号库、结论文案与媒体库页逐字一致、
 * 同一时刻只有一块面板（两页不撞节点标识）。12-08 用户是在番号库看见牌子才发现"这条没算已看"的，
 * 所以那一页必须问得出来；两处画的是同一个组件，文案不同就是判定被抄了第二份。
 */
import { expect, test } from '@playwright/test';
import { extensionPageUrl, launchExtensionContext, readExtensionId, resolveExtensionHarnessOptions, seedExtensionStorage, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';

const FAKE_URL = 'http://media.test.invalid:8096';
const FAKE_API_KEY = 'E2E-FAKE-APIKEY-never-echo';
const FAKE_TITLE = 'E2E-假片名-never-echo';

const serverJson = () => ({ id: 'e2e-1', type: 'emby', name: '合成库', url: FAKE_URL, apiKey: FAKE_API_KEY, enabled: true });

function seeded(options: { played: boolean; withIndex?: boolean }): Record<string, unknown> {
  const now = Date.now();
  return {
    settings: {
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      emby: {
        enabled: true,
        recognitionEnabled: true,
        libraryEnabled: true,
        libraryStatus: { enabled: true },
        syncIntervalMinutes: 60,
        mediaServers: [serverJson()],
      },
      display: {},
      libraryMatchStatus: {},
    },
    emby_library_state: options.withIndex === false ? null : {
      updatedAt: now - 60_000,
      entries: {
        'ABC-123': [{
          serverType: 'emby',
          serverName: '合成库',
          serverUrl: FAKE_URL,
          itemId: 'item-1',
          itemName: FAKE_TITLE,
          path: `/mnt/media/${FAKE_TITLE}.mp4`,
          coverImageUrl: `${FAKE_URL}/Items/item-1/Images/Primary?api_key=${FAKE_API_KEY}`,
          updatedAt: now - 60_000,
          userData: options.played
            ? { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: now - 60_000 }
            : { played: false, percent: 35, positionTicks: 35, runtimeTicks: 100, lastPlayedAt: now - 60_000 },
        }],
      },
      serverResults: [],
    },
    viewed: {
      'e2e-rec-1': { id: 'e2e-rec-1', videoCode: 'ABC-123', title: FAKE_TITLE, status: options.played ? 'viewed' : 'browsed', createdAt: now, updatedAt: now },
    },
  };
}

async function runDiag(page: import('@playwright/test').Page, code: string): Promise<string> {
  await page.locator('#media-state-diag-code').fill(code);
  await page.locator('#media-state-diag-run').click();
  await expect(page.locator('#media-state-diag-result')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  return (await page.locator('#media-state-diag-result').innerText()).replace(/\s+/g, ' ').trim();
}

test('媒体库页的取证入口：点一次出结论、换一种卡法换一句话、复制走的就是屏幕上那段', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile-diag') } as never,
    process.cwd(),
  );
  let context: Awaited<ReturnType<typeof launchExtensionContext>> | undefined;
  try {
    context = await launchExtensionContext(harness, { headless: false, channel: 'chromium', extraArgs: ['--no-proxy-server'] });
    // 取证只读本机数据；这里再把所有对外请求掐掉，保证这一场一个字都不出本机
    await context.route(/^https?:\/\//, (route) => (new URL(route.request().url()).origin === FAKE_URL ? route.continue() : route.abort()));
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);

    await seedExtensionStorage(context, seeded({ played: false }));
    const page = await context.newPage();
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-media'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#media-state-diag')).toBeVisible({ timeout: 40_000 });
    await expect(page.locator('#media-state-diag-copy')).toBeDisabled();

    // —— 场一：进度没到线（卡在第 6 环）
    const stalled = await runDiag(page, 'ABC-123');
    expect(stalled).toContain('ABC-123');
    expect(stalled).toContain('第 6 环');
    expect(stalled).toContain('对上的条目算不算已看');
    expect(stalled).toContain('只播到 35%');
    expect(stalled).toContain('下一步：');
    expect(stalled).toContain('九环逐条：');
    expect(stalled).toContain('没有发任何请求');
    // 屏幕上不许有内部说法，也不许有凭据与片名
    for (const banned of ['判定链', '归一', '候选', '命中表', '两维', '兜底', '口径', FAKE_API_KEY, 'api_key=', FAKE_TITLE, FAKE_URL]) {
      expect(stalled, `界面上出现了 ${banned}`).not.toContain(banned);
    }

    // —— 复制这段：交出去的那段文本必须就是屏幕上那段
    //     （扩展页 origin 是 opaque，剪贴板权限授不进来、readText 会挂住不回，
    //      所以这里接住 writeText 的实参来证明真的送进了剪贴板，同时断那枚按钮自己说了「已复制」。）
    await page.evaluate(() => {
      const host = window as unknown as { __clipboardProbe: string | null };
      host.__clipboardProbe = null;
      const original = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = (text: string) => {
        host.__clipboardProbe = text;
        return original(text);
      };
    });
    await page.locator('#media-state-diag-copy').click();
    await expect(page.locator('#media-state-diag-copy-state')).toContainText('已复制', { timeout: 20_000 });
    const handedOver = String(await page.evaluate(() => (window as unknown as { __clipboardProbe: string | null }).__clipboardProbe ?? ''));
    expect(handedOver, '复制按钮没把文本交给剪贴板').not.toBe('');
    for (const line of handedOver.split('\n')) {
      expect(stalled.replace(/\s+/g, ' '), `复制出去的一行不在屏幕上：${line}`).toContain(line.replace(/\s+/g, ' '));
    }
    for (const secret of [FAKE_API_KEY, 'api_key=', FAKE_TITLE, FAKE_URL]) {
      expect(handedOver, `复制的文本里有 ${secret}`).not.toContain(secret);
    }

    // —— 场二：本机压根没这份名单（换一句：卡在第 3 环）
    await seedExtensionStorage(context, seeded({ played: false, withIndex: false }));
    const noIndex = await runDiag(page, 'ABC-123');
    expect(noIndex).toContain('第 3 环');
    expect(noIndex).not.toBe(stalled);

    // —— 场三：这条已经播完（不再卡在第 6 环）
    await seedExtensionStorage(context, seeded({ played: true }));
    const passed = await runDiag(page, 'ABC-123');
    expect(passed).not.toContain('只播到 35%');
    expect(passed).toContain('真实已看');

    // —— 场四：查一条本机根本没有的番号，要说清查不到，不空转
    const missing = await runDiag(page, 'NOPE-404');
    expect(missing).toContain('查不到「NOPE-404」');
    expect(missing).not.toMatch(/卡在第 \d+ 环/);

    // —— 场五：什么都不填就点，界面要说出该填什么
    await page.locator('#media-state-diag-code').fill('');
    await page.locator('#media-state-diag-run').click();
    await expect(page.locator('#media-state-diag-result')).toContainText('先填一个番号', { timeout: 20_000 });

    await page.close();
  } finally {
    await context?.close();
  }
});

/** 挂载层给节点加的容器 id（与 mountMediaStateDiag 的导出同源）。 */
const RECORDS_MOUNT = 'media-state-diag-records';

test('番号库页的取证入口：落点在番号库、结论与媒体库页逐字一致、同一时刻只有一块面板', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile-diag-records') } as never,
    process.cwd(),
  );
  let context: Awaited<ReturnType<typeof launchExtensionContext>> | undefined;
  try {
    context = await launchExtensionContext(harness, { headless: false, channel: 'chromium', extraArgs: ['--no-proxy-server'] });
    await context.route(/^https?:\/\//, (route) => (new URL(route.request().url()).origin === FAKE_URL ? route.continue() : route.abort()));
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);

    // 卡在第 6 环那份现场：两页读到的是同一份本机数据，所以结论应当逐字相同
    await seedExtensionStorage(context, seeded({ played: false }));
    const page = await context.newPage();

    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-records'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator(`#${RECORDS_MOUNT} #media-state-diag`)).toBeVisible({ timeout: 40_000 });
    await expect(page.locator(`#${RECORDS_MOUNT} #media-state-diag-copy`)).toBeDisabled();

    const onRecords = await runDiag(page, 'ABC-123');
    expect(onRecords).toContain('ABC-123');
    expect(onRecords).toContain('第 6 环');
    expect(onRecords).toContain('只播到 35%');
    expect(onRecords).toContain('下一步：');
    expect(onRecords).toContain('九环逐条：');
    expect(onRecords).toContain('没有发任何请求');
    for (const banned of ['判定链', '归一', '候选', '命中表', '两维', '兜底', '口径', FAKE_API_KEY, 'api_key=', FAKE_TITLE, FAKE_URL]) {
      expect(onRecords, `番号库界面上出现了 ${banned}`).not.toContain(banned);
    }

    // 同一时刻只有一块面板：换到媒体库页后，番号库那页的节点不该留在 DOM 里
    expect(await page.locator('#media-state-diag').count()).toBe(1);
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-media'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#tab-media #media-state-diag')).toBeVisible({ timeout: 40_000 });
    expect(await page.locator('#media-state-diag').count(), '两块面板同时在 DOM 里就会撞节点标识').toBe(1);

    // 两处同源最硬的一条证据：同一个现场、同一个番号，两页给的那句话逐字一样
    await page.locator('#media-state-diag-code').fill('ABC-123');
    await page.locator('#media-state-diag-run').click();
    await expect(page.locator('#media-state-diag-result')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
    const onMedia = (await page.locator('#media-state-diag-result').innerText()).replace(/\s+/g, ' ').trim();
    const strip = (text: string): string => text.replace(/^查这条为什么没算已看\s*/, '');
    expect(strip(onMedia), '两页的说法不一致：判定或文案被抄了第二份').toBe(strip(onRecords));

    await page.close();
  } finally {
    await context?.close();
  }
});
