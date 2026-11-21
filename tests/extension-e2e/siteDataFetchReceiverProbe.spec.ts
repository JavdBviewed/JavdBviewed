/** @file siteDataFetchReceiverProbe.spec.ts @description 冒烟配套探针：SW 内对比绑定/解绑 receiver 的 fetch 调用，实证 transport 缺陷 @module tests/extension-e2e */
import { test } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import { launchExtensionContext, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';

const EPOCH = 'e2e-epoch-1';

function options(profile: string) {
  return resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
}

test('service-worker fetch receiver probe (site-data transport defect repro)', async ({}, info) => {
  test.setTimeout(90_000);
  const context = await launchExtensionContext(options(info.outputPath('profile')), { headless: true });
  let hits = 0;
  await context.route(/^https?:\/\//, route => {
    const url = route.request().url();
    if (url.startsWith('http://cloud.test.invalid/')) {
      hits += 1;
      return route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify({ schemaVersion: 1, schemaVersions: [1], instanceId: 'default', datasetEpoch: EPOCH, capabilities: ['identity-proof-facts/1'] }) });
    }
    return route.abort();
  });
  await suppressReleaseAnnouncementForTest(context);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 30_000 });
  // 复刻 siteDataFetchTransport.ts:44/91 的调用形态：globalThis.fetch 挂到对象方法上、以实例为 receiver 调用。
  const probe = await worker.evaluate(async () => {
    const url = 'http://cloud.test.invalid/v1/site-data/capabilities';
    const out: Record<string, string> = {};
    try { const r = await globalThis.fetch(url); out.viaGlobalThis = 'status ' + r.status; } catch (e) { out.viaGlobalThis = 'ERR ' + String(e); }
    const holder = { f: globalThis.fetch };
    try { const r = await holder.f(url); out.viaMethodReceiver = 'status ' + r.status; } catch (e) { out.viaMethodReceiver = 'ERR ' + String(e); }
    const { f } = globalThis;
    try { const r = await f(url); out.viaUnboundCall = 'status ' + r.status; } catch (e) { out.viaUnboundCall = 'ERR ' + String(e); }
    return out;
  });
  console.log('[probe] ' + JSON.stringify(probe) + ' route-hits=' + hits);
  fs.writeFileSync(info.outputPath('fetch-receiver-probe.json'), JSON.stringify({ probe, hits }, null, 2));
  await context.close();
});
