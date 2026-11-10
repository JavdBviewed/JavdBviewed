/** Real MV3/IDB/Chrome alarms, synthetic pages through a local-only fixture proxy. */
import { test, expect, type Page, type Worker } from '@playwright/test';
import { type ServerResponse } from 'node:http';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { actor, actorUrl, options, fixtureProxy, fulfill, dashboard, send, exported } from './helpers/sourceSubscriptionFixture';
const key = 'source_subscription_scheduling_v1';
const alarm = 'source-subscription-check-v1';
async function state(page: Page): Promise<any> { const result = await send(page, { type: 'SOURCE_SUBSCRIPTION:RUNTIME' });expect(result.success).toBe(true);return result.runtime; }
async function createSubscription(page: Page) { expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:SET', ref: actor, name: 'Synthetic actor', url: actorUrl, enabled: true, removed: false, expectedRevision: 0 })).success).toBe(true);await page.getByRole('button', { name: '刷新列表', exact: true }).click(); }
async function fireDue(worker: Worker) {
  // Move only the test clock deadline; dispatch uses a real Chrome alarm and production listener.
  await worker.evaluate(async ({ key, alarm }) => {
    const value = (await chrome.storage.local.get(key))[key];
    if (value) { for (const entry of value.entries) entry.nextCheckAt = Date.now();await chrome.storage.local.set({ [key]: value }); }
    await chrome.alarms.create(alarm, { when: Date.now() + 100 });
  }, { key, alarm });
}
test('device scheduling advances one page per alarm, survives interruption and never authorizes a restored browser', async ({}, info) => {
  test.setTimeout(150000);
  const profiles = [info.outputPath('profile-schedule'), info.outputPath('profile-restored')];
  const reads: string[] = [];let hold = false;let held: { response: ServerResponse; url: URL } | undefined;
  const proxy = await fixtureProxy((url, response) => { reads.push(url.pathname);if (hold) { held = { response, url };return; }fulfill(response, url); });
  const launch = (profile: string) => launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  let context = await launch(profiles[0]);
  try {
    await suppressReleaseAnnouncementForTest(context);let page = await dashboard(context);await createSubscription(page);
    const select = page.getByLabel('Synthetic actor 自动检查');await expect(select).toHaveValue('0');
    await select.selectOption('60');await expect.poll(async () => (await state(page)).entries.length).toBe(1);
    let worker = context.serviceWorkers()[0];expect(await worker.evaluate(name => chrome.alarms.get(name), alarm)).toMatchObject({ periodInMinutes: 1 });
    await fireDue(worker);await expect.poll(async () => (await state(page)).last?.outcome, { timeout: 30000 }).toBe('partial');
    let saved = await exported(page);expect(saved.sourceSubscriptions[0].scan.pages).toBe(1);expect(reads).toEqual(['/star/synthetic-a']);
    expect(saved.sourceWorks).toHaveLength(2);const firstTime = saved.sourceWorks[0].discoveredAt;
    hold = true;await fireDue(worker);await expect.poll(() => Boolean(held)).toBe(true);
    await page.close();page = await dashboard(context);await expect(page.getByText('自动检查中', { exact: false })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });await page.screenshot({ path: info.outputPath('activity-mobile.png'), fullPage: true });expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await context.close();hold = false;held = undefined;
    context = await launch(profiles[0]);page = await dashboard(context);worker = context.serviceWorkers()[0];
    await expect.poll(async () => (await state(page)).last?.outcome).toBe('interrupted');
    expect((await state(page)).entries).toHaveLength(1);expect((await exported(page)).sourceSubscriptions[0].scan.pages).toBe(1);
    await fireDue(worker);await expect.poll(async () => (await state(page)).last?.outcome, { timeout: 30000 }).toBe('complete');
    saved = await exported(page);expect(saved.sourceSubscriptions[0].scan.pages).toBe(2);expect(saved.sourceWorks).toHaveLength(3);
    expect(saved.sourceWorks[0].discoveredAt).toBe(firstTime);expect(reads).toEqual(['/star/synthetic-a', '/star/synthetic-a/2', '/star/synthetic-a/2']);
    expect((await state(page)).entries[0].nextCheckAt).toBeGreaterThan(Date.now() + 3500000);
    await context.close();context = await launch(profiles[1]);await suppressReleaseAnnouncementForTest(context);page = await dashboard(context);worker = context.serviceWorkers()[0];
    expect((await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(saved) })).success).toBe(true);
    expect((await state(page)).entries).toEqual([]);expect(await worker.evaluate(name => chrome.alarms.get(name), alarm)).toBeUndefined();
    await fireDue(worker);await expect.poll(async () => await worker.evaluate(name => chrome.alarms.get(name), alarm)).toBeUndefined();
    expect(reads).toHaveLength(3);expect((await exported(page)).sourceWorks).toEqual(saved.sourceWorks);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ kind: 'synthetic-pages-real-mv3-alarms', reads, pages: 2, works: 3, interruptedRecovery: true, newProfileHasNoAuthorization: true, nativeProviderAcceptance: false }, null, 2));
  } finally { await context.close();await Promise.all(profiles.map(profile => rm(profile, { recursive: true, force: true })));proxy.close(); }
});
test('a reopened Dashboard stops or disables an automatic run without accepting its late page', async ({}, info) => {
  const profile = info.outputPath('profile-stop');let held: { response: ServerResponse; url: URL } | undefined;
  const proxy = await fixtureProxy((url, response) => { held = { response, url }; });
  const context = await launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  try {
    await suppressReleaseAnnouncementForTest(context);let page = await dashboard(context);const worker = context.serviceWorkers()[0];await createSubscription(page);
    await page.getByLabel('Synthetic actor 自动检查').selectOption('60');await expect.poll(async () => (await state(page)).entries.length).toBe(1);
    await fireDue(worker);await expect.poll(() => Boolean(held)).toBe(true);
    await page.close();page = await dashboard(context);await page.getByRole('button', { name: '停止本次检查', exact: true }).click();
    await expect.poll(async () => (await state(page)).entries[0].subscriptionRevision).toBe(2);
    fulfill(held!.response, held!.url);await expect.poll(async () => (await state(page)).last?.outcome).toBe('stopped');
    expect((await state(page)).entries[0].nextCheckAt).toBeGreaterThan(Date.now() + 3500000);
    expect((await exported(page)).sourceWorks).toEqual([]);
    held = undefined;await fireDue(worker);await expect.poll(() => Boolean(held)).toBe(true);
    await page.getByLabel('Synthetic actor 自动检查').selectOption('0');await expect.poll(async () => (await state(page)).entries.length).toBe(0);
    fulfill(held!.response, held!.url);await expect.poll(async () => (await state(page)).active).toBeUndefined();
    expect((await exported(page)).sourceWorks).toEqual([]);expect(await worker.evaluate(name => chrome.alarms.get(name), alarm)).toBeUndefined();
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ kind: 'synthetic-pages-real-mv3-alarms', stoppedFromReopenedPage: true, latePagesCommitted: 0, scheduleRevoked: true, nativeProviderAcceptance: false }, null, 2));
  } finally { await context.close();await rm(profile, { recursive: true, force: true });proxy.close(); }
});
