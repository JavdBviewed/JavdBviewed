/** 合成来源走真实MV3/IDB，只证明自动比较机制，不替代真实跨站profile验收。 */
import { test, expect, type Worker } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl } from '../../scripts/extensionHarness';
import { options, send } from './helpers/sourceSubscriptionFixture';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { SourceMovieInput } from '../../apps/extension/src/shared/protocols/sourceMovie';
const stores = ['movieStates', 'sourceHeads', 'sourceObservations', 'sourceSubscriptions', 'sourceWorks'];
function input(siteId: string, externalId: string, localeHint = 'und', code = 'ABC-001', uc = '0'): SourceMovieInput {
  return { ref: { siteId, kind: 'movie', externalId }, sourceUrl: `https://${siteId === 'javbus' ? 'www.javbus.com' : `${siteId}.example`}/${externalId}`, localeHint,
    fields: { code: { value: code, coverage: 'complete' }, title: { value: `${siteId} ${externalId} synthetic title`, coverage: 'complete' } },
    identity: { scheme: 'av-catalog', code, facts: [{ name: 'javbus.uc', value: uc }] } };
}
function pair(value: SourceMovieInput) {
  const head = advanceSourceMovie(undefined, value, 1)!;
  return { head, observation: { key: [head.key, 1], headKey: head.key, revision: 1, observedAt: 1, input: value } };
}
async function snapshot(worker: Worker) {
  return worker.evaluate(async names => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('javdb_multisite_v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const tx = db.transaction(names, 'readonly'); const rows: Record<string, unknown[]> = {};
    for (const name of names) rows[name] = await new Promise<unknown[]>((resolve, reject) => { const r = tx.objectStore(name).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const indexNames = Array.from(tx.objectStore('sourceHeads').indexNames); db.close(); return { version: db.version, indexNames, rows };
  }, stores);
}
async function save(worker: Worker, rows: ReturnType<typeof pair>[], initialize = false) {
  await worker.evaluate(async ({ rows, names, initialize }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = initialize ? indexedDB.open('javdb_multisite_v1', 4) : indexedDB.open('javdb_multisite_v1');
      r.onupgradeneeded = () => {
        for (const name of names) { const store = r.result.createObjectStore(name, { keyPath: 'key' });
          if (name === 'sourceObservations') store.createIndex('by-head', 'headKey');
          if (name === 'sourceHeads') store.createIndex('by-ref', ['ref.siteId', 'ref.kind', 'ref.externalId']);
          if (name === 'movieStates') store.createIndex('by-legacy', 'legacyRecordId');
        }
      }; r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    const tx = db.transaction(['sourceHeads', 'sourceObservations'], 'readwrite');
    for (const row of rows) { tx.objectStore('sourceHeads').put(row.head); tx.objectStore('sourceObservations').put(row.observation); }
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }); db.close();
  }, { rows, names: stores, initialize });
}
test('v4 upgrades without row changes and automatic comparison respects independent proof, counterevidence and unlink', async ({}, info) => {
  const profile = info.outputPath('profile-automatic'); const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort()); await suppressReleaseAnnouncementForTest(context);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const rows = [pair(input('javbus', 'ABC-001')), pair(input('javbus', 'abc-001')), pair(input('future-fourth', 'ABC-001'))];
    await save(worker, rows, true); const before = await snapshot(worker); expect(before.version).toBe(4);
    const page = await context.newPage(); await page.goto(extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-sources');
    await expect(page.locator('[data-source-library-page]')).toBeVisible();
    const project = (key: string) => send(page, { type: 'SOURCE_MOVIE:PROJECT', key });
    for (const row of rows.slice(0, 2)) {
      const result = await project(row.head.key); expect(result.success, result.error).toBe(true);
      expect(result.projection.basis).toBe('proven-identity');
      expect(result.projection.members.map((r: any) => r.externalId)).toEqual(['ABC-001', 'abc-001']);
    }
    expect((await project(rows[2].head.key)).projection.members).toHaveLength(1);
    const after = await snapshot(worker); expect(after.version).toBe(8); expect(after.indexNames).toEqual(['by-identity-code', 'by-ref']); expect(after.rows).toEqual(before.rows); // 11-23 提交 7e25388dd 把站点新库升到 8，这里停在写它那天（之后一直恒红）；:50 的 4 是夹具自己开库传的版本，不是站点库版本，保留
    await page.locator('[data-source-library-page]').getByRole('button').filter({ hasText: 'javbus' }).first().click();
    await page.getByRole('button', { name: '比较关联资料', exact: true }).click();
    const panel = page.locator('[data-source-projection]'); await expect(panel).toContainText('按来源身份依据自动识别'); await expect(panel).toContainText('2 个影片来源');
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: info.outputPath('automatic-mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // 另一语言的不同code不在最初索引命中内，也必须阻止该subject自动对应。
    await save(worker, [pair(input('javbus', 'abc-001', 'en', 'XYZ-002'))]);
    const counter = await snapshot(worker);
    expect((await project(rows[0].head.key)).projection.members).toHaveLength(1);
    expect((await snapshot(worker)).rows).toEqual(counter.rows);
    await save(worker, [pair(input('javbus', 'abc-001', 'en'))]);
    expect((await project(rows[0].head.key)).projection.members).toHaveLength(2);
    // 在同号索引读取时排队并发写；旧事务必须返回完整旧组，下一次才看到反证。
    await worker.evaluate(row => {
      const original = IDBIndex.prototype.getAll;
      const status = { fired: false, committed: false };
      (globalThis as any).__automaticSnapshotTest = status;
      IDBIndex.prototype.getAll = function (...args) {
        const result = original.apply(this, args);
        if (this.name === 'by-identity-code') {
          IDBIndex.prototype.getAll = original; status.fired = true;
          const tx = this.objectStore.transaction.db.transaction(['sourceHeads', 'sourceObservations'], 'readwrite');
          tx.objectStore('sourceHeads').put(row.head); tx.objectStore('sourceObservations').put(row.observation);
          tx.oncomplete = () => { status.committed = true; };
        }
        return result;
      };
    }, pair(input('javbus', 'abc-001', 'ja', 'XYZ-002')));
    expect((await project(rows[0].head.key)).projection.members).toHaveLength(2);
    await expect.poll(() => worker.evaluate(() => (globalThis as any).__automaticSnapshotTest)).toEqual({ fired: true, committed: true });
    expect((await project(rows[0].head.key)).projection.members).toHaveLength(1);
    await save(worker, [pair(input('javbus', 'abc-001', 'ja'))]);
    expect((await project(rows[0].head.key)).projection.members).toHaveLength(2);
    // 版本矛盾：同号候选证明了不同影片分类时不静默选一个，冲突显式暴露且各自保留。
    await save(worker, [pair(input('javbus', 'abc-001', 'en', 'ABC-001', '1'))]);
    const editionCounter = await project(rows[0].head.key);
    expect(editionCounter.projection.members).toHaveLength(1);
    expect(editionCounter.projection.conflicts).toEqual([{ key: siteMovieKey(rows[1].head.ref), reason: 'edition' }]);
    await panel.getByRole('button', { name: '刷新比较' }).click();
    await expect(panel).toContainText('未自动对应');
    await save(worker, [pair(input('javbus', 'abc-001', 'en'))]);
    expect((await project(rows[0].head.key)).projection.members).toHaveLength(2);
    await panel.getByRole('button', { name: '刷新比较' }).click();
    await expect(panel).not.toContainText('未自动对应');
    const unlink = await send(page, { type: 'SITE_MOVIE:UNBIND', ref: rows[1].head.ref, expectedBindingRevision: 0 }); expect(unlink.success, unlink.error).toBe(true);
    await panel.getByRole('button', { name: '刷新比较' }).click(); await expect(panel).toContainText('1 个影片来源');
    expect((await project(rows[1].head.key)).projection.members).toHaveLength(1);
    const final = await snapshot(worker); expect(final.rows.movieStates).toHaveLength(1);
    expect((final.rows.movieStates[0] as any).bindingRevision).toBe(1);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ synthetic: true, realProviderAcceptance: false, migration: '4-to-5', preservedAllRowsOnUpgrade: true, genericIndexBuilt: true, symmetricAutomaticMembers: 2, unknownSiteExcluded: true, differentCodeCounterevidenceExcluded: true, differentEditionConflictExposed: true, explicitUnlinkPreserved: true, projectionWrites: 0, concurrentReadSnapshotPreserved: true }, null, 2));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
