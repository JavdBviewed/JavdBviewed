/**
 * 演员库页上的订阅管理确实管得住后台：把一条订阅在这里暂停，那条每 1 分钟一次的闹钟就没了。
 * 页面为合成 JavBus 结构（与 sourceSubscriptionScheduling 同一套夹具），不代表真站验收。
 */
import { test, expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { actor, actorUrl, options, dashboard, send, fixtureProxy, fulfill } from './helpers/sourceSubscriptionFixture';
const alarm = 'source-subscription-check-v1';
async function state(page: import('@playwright/test').Page): Promise<any> { const result = await send(page, { type: 'SOURCE_SUBSCRIPTION:RUNTIME' });expect(result.success).toBe(true);return result.runtime; }
async function alarmOf(worker: import('@playwright/test').Worker) { return worker.evaluate((name: string) => chrome.alarms.get(name), alarm); }
test('pausing a subscription on the actors page removes the device alarm', async ({}, info) => {
  test.setTimeout(150000);
  const profile = info.outputPath('profile-actors-alarm');
  const proxy = await fixtureProxy((url, response) => { fulfill(response, url); });
  const context = await launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  try {
    await suppressReleaseAnnouncementForTest(context);
    // 这一段落在用户导航得到的页面上：信息库 → 演员库。
    const page = await dashboard(context);
    expect(page.url()).toContain('#tab-info-actors');
    expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:SET', ref: actor, name: 'Synthetic actor', url: actorUrl, enabled: true, removed: false, expectedRevision: 0 })).success).toBe(true);
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'JavBus · 1 位演员' })).toBeVisible();
    const worker = context.serviceWorkers()[0];
    // 开启本机自动检查：后台因此建了一条每 1 分钟一次的闹钟。
    await page.getByLabel('Synthetic actor 自动检查').selectOption('60');
    await expect.poll(async () => (await state(page)).entries.length).toBe(1);
    const before = await alarmOf(worker);
    expect(before).toMatchObject({ periodInMinutes: 1 });
    // 在演员库页暂停这条订阅。
    await page.getByRole('button', { name: '暂停订阅', exact: true }).click();
    await expect.poll(async () => (await state(page)).entries.length).toBe(0);
    const after = await alarmOf(worker);
    const entriesAfterPause = (await state(page)).entries;
    expect(after).toBeUndefined();
    // 恢复之后计划回来，闹钟也回来：这块不是只把按钮点灭。
    await page.getByRole('button', { name: '恢复订阅', exact: true }).click();
    await page.getByLabel('Synthetic actor 自动检查').selectOption('60');
    await expect.poll(async () => (await state(page)).entries.length).toBe(1);
    const resumed = await alarmOf(worker);
    expect(resumed).toMatchObject({ periodInMinutes: 1 });
    // 三格读数原样落盘：后台侧 chrome.alarms.get 的真实返回值，不是推断。
    await writeFile(info.outputPath('safe-actors-alarm.json'), JSON.stringify({
      kind: 'synthetic-page-real-mv3-alarm', landing: '#tab-info-actors', alarmName: alarm,
      alarmBeforePause: before ?? null, entriesAfterPause, alarmAfterPause: after ?? null, alarmAfterResume: resumed ?? null,
      nativeProviderAcceptance: false,
    }, null, 2));
  } finally { await context.close();await rm(profile, { recursive: true, force: true });proxy.close(); }
});
