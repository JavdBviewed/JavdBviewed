/** 准确原站引用对应的真实MV3/IDB验收；全部记录合成，禁止访问外站。 */
import { test, expect, type Page, type Worker } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl } from '../../scripts/extensionHarness';
import { options, send, exported, fixtureProxy } from './helpers/sourceSubscriptionFixture';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { siteMovieKey, sourceWriteExpectation } from '../../apps/extension/src/shared/protocols/siteMovie';
import { seedSourceLibrary as seed, restoreSourceLibrary, SOURCE_LIBRARY_ONLY } from './helpers/sourceLibrarySeed';
const ref = { siteId: 'javdb', kind: 'movie', externalId: 'AbC123' } as const;
const record = { id: 'synthetic-old-key', title: 'Existing synthetic movie', videoCode: 'ABC-001', javdbUrl: 'https://javdb575.com/v/AbC123', status: 'viewed', userNotes: 'Keep personal notes', tags: ['synthetic'], listIds: ['local-exact'], mediaStateOverrides: { realWatched: true }, createdAt: 1, updatedAt: 2 };
async function put(page: Page, value: Record<string, unknown>) { expect((await send(page, { type: 'DB:VIEWED_PUT', payload: { record: value } })).success).toBe(true); }
async function get(page: Page, id = record.id) { return (await send(page, { type: 'DB:VIEWED_GET', payload: { id } })).record; }
async function view(page: Page) { const result = await send(page, { type: 'SITE_MOVIE:GET', ref });expect(result.success, result.error).toBe(true);return result.movie; }
function sourceBackup() {
  const input = { ref, sourceUrl: 'https://javdb.com/v/AbC123', localeHint: 'und', fields: { code: { value: 'ABC-001', coverage: 'complete' as const }, title: { value: 'Synthetic source title', coverage: 'complete' as const } } };
  const head = advanceSourceMovie(undefined, input, 1)!;
  return { format: 'javdb-source-library', version: 1, exportedAt: 3, movieStates: [], sourceHeads: [head], sourceObservations: [{ key: [head.key, 1], headKey: head.key, revision: 1, observedAt: 1, input }] };
}
async function withBrowser(info: { outputPath(name: string): string }, run: (page: Page, worker: Worker) => Promise<void>) {
  const profile = info.outputPath('profile');const proxy = await fixtureProxy((_url, response) => response.writeHead(404).end());
  const context = await launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  try {
    await context.route(/^https?:\/\//, route => route.abort());await suppressReleaseAnnouncementForTest(context);
    const page = await context.newPage();await page.goto(extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-sources');await expect(page.locator('[data-source-library-page]')).toBeVisible();
    await seed(page, sourceBackup());
    expect((await send(page, { type: 'DB:LISTS_PUT', payload: { record: { id: 'local-exact', name: 'Synthetic list', type: 'local', source: 'local', createdAt: 1, updatedAt: 1 } } })).success).toBe(true);
    await put(page, record);const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');await run(page, worker);
  } finally { await context.close();await rm(profile, { recursive: true, force: true });proxy.close(); }
}
test('shares an exact registered page through extension state writes and keeps explicit unlink durable', async ({}, info) => {
  await withBrowser(info, async (page, worker) => {
    const before = await get(page);expect(await view(page)).toMatchObject({ status: 'viewed', bindingRevision: 0, authority: { kind: 'legacy', via: 'same-source', legacyRecordId: record.id }, shared: { userNotes: record.userNotes } });
    expect((await exported(page)).movieStates).toEqual([]);expect(await get(page)).toEqual(before);
    expect((await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0 })).success).toBe(false);
    await page.reload();await page.locator('[data-source-library-page]').getByRole('button').filter({ hasText: 'Synthetic source title' }).click();
    // 12-07：这页详情里的操作区（状态按钮／拓展收藏／本地清单／解除关联）随页删除，
    // 同一批写改由消息发出，落库结果逐条照旧断言。界面文案那两条（"已按原站页面对应"、
    // "这条来源使用独立的拓展状态"）只在被删的那段渲染，随界面删除；
    // 同一批文案在原站详情页面板上仍由 automaticMovieState.spec.ts 钉住。
    const current = await view(page);
    expect((await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: current.bindingRevision, ...sourceWriteExpectation(current) })).success).toBe(true);
    expect(await view(page)).toMatchObject({ status: 'want' });
    const favorited = await view(page);
    expect((await send(page, { type: 'SITE_MOVIE:SET_FAVORITE', ref, isFavorite: true, expectedBindingRevision: favorited.bindingRevision, ...sourceWriteExpectation(favorited) })).success).toBe(true);
    expect((await get(page)).isFavorite).toBe(true);
    const listed = await view(page);
    expect((await send(page, { type: 'SITE_MOVIE:SET_LIST', ref, listId: 'local-exact', included: false, expectedBindingRevision: listed.bindingRevision, ...sourceWriteExpectation(listed) })).success).toBe(true);
    expect((await view(page)).listIds).toEqual([]);
    const saved = await get(page);expect(saved).toMatchObject({ id: record.id, status: 'want', isFavorite: true, listIds: [], userNotes: record.userNotes, tags: record.tags, mediaStateOverrides: record.mediaStateOverrides, javdbUrl: record.javdbUrl });
    expect((await exported(page)).movieStates).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });await page.screenshot({ path: info.outputPath('exact-source-mobile.png'), fullPage: true });expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const beforeUnlink = await view(page);
    expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref, expectedBindingRevision: beforeUnlink.bindingRevision, ...sourceWriteExpectation(beforeUnlink) })).success).toBe(true);
    expect(await view(page)).toMatchObject({ authority: { kind: 'local' }, status: 'untracked', bindingRevision: 1 });expect(await get(page)).toEqual(saved);
    await page.reload();expect((await view(page)).authority.kind).toBe('local');expect((await exported(page)).movieStates).toMatchObject([{ key: siteMovieKey(ref), bindingRevision: 1 }]);
    expect((await worker.evaluate(() => indexedDB.databases())).filter(db => db.name === 'javdb_v1' || db.name === 'javdb_multisite_v1')).toEqual(expect.arrayContaining([{ name: 'javdb_v1', version: 14 }, { name: 'javdb_multisite_v1', version: 8 }])); // 11-23 提交 7e25388dd 把站点新库升到 8，这里停在写它那天（之后一直恒红）
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ readsDoNotBindOrWrite: true, automaticExactPage: true, writesProtectUserFields: true, favoriteAndLists: true, durableExplicitUnlink: true, databases: [14, 4], providerAcceptance: false }));
  });
});
async function injectInterveningWrite(worker: Worker, change: 'url' | 'duplicate' | 'tombstone') {
  await worker.evaluate(({ source, change }) => {
    const original = IDBObjectStore.prototype.openCursor;let armed = true;
    (globalThis as any).restoreExactCursor = () => { IDBObjectStore.prototype.openCursor = original; };
    IDBObjectStore.prototype.openCursor = function (...args: Parameters<IDBObjectStore['openCursor']>) {
      const request = original.apply(this, args);const store = this;
      if (this.name === 'viewedRecords' && this.transaction.mode === 'readonly' && armed) {
        request.addEventListener('success', () => {
          if (request.result || !armed) return;armed = false;
          // 在读取事务结束前排入真实独立写事务，必须先于后续状态patch事务执行。
          const tx = store.transaction.db.transaction('viewedRecords', 'readwrite');
          const next = change === 'url' ? { ...source, javdbUrl: 'https://javdb.com/v/Other' } : change === 'duplicate' ? { ...source, id: 'synthetic-duplicate' } : { ...source, deletedAt: 9 };
          tx.objectStore('viewedRecords').put(next);
        });
      }
      return request;
    };
  }, { source: record, change });
}
for (const change of ['url', 'duplicate', 'tombstone'] as const) test(`rechecks the exact source inside the write transaction after a concurrent ${change}`, async ({}, info) => {
  await withBrowser(info, async (page, worker) => {
    expect((await view(page)).authority.via).toBe('same-source');await injectInterveningWrite(worker, change);
    try {
      const result = await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0, expectedSourceRecordId: record.id });expect(result.success).toBe(false);
    } finally { await worker.evaluate(() => { (globalThis as any).restoreExactCursor();delete (globalThis as any).restoreExactCursor; }); }
    const saved = await get(page);expect(saved.status).toBe('viewed');expect(saved.userNotes).toBe(record.userNotes);expect((await exported(page)).movieStates).toEqual([]);
    if (change === 'url') expect(saved.javdbUrl).toContain('/v/Other');
    if (change === 'duplicate') { expect(await get(page, 'synthetic-duplicate')).toBeTruthy();expect(await view(page)).toMatchObject({ identityConflict: true, authority: { kind: 'local' } }); }
    if (change === 'tombstone') {
      expect(saved.deletedAt).toBe(9);expect(await view(page)).toMatchObject({ status: null, authority: { kind: 'unavailable', via: 'same-source' } });
      expect((await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0 })).success).toBe(false);
      expect((await exported(page)).movieStates).toEqual([]);
      expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref, expectedBindingRevision: 0, expectedSourceRecordId: record.id })).success).toBe(true);
      expect((await view(page)).authority.kind).toBe('local');expect((await get(page)).deletedAt).toBe(9);
    }
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ change, interveningTransactionCommitted: true, statusWriteRejected: true, noManualBinding: true }));
  });
});
test('batches exact source lookup and checks identity ambiguity including tombstones', async ({}, info) => {
  await withBrowser(info, async (page, worker) => {
    await worker.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('javdb_v1');r.onsuccess = () => resolve(r.result);r.onerror = () => reject(r.error); });
      const tx = db.transaction('viewedRecords', 'readwrite');for (let i = 0; i < 10000; i++) tx.objectStore('viewedRecords').put({ id: `performance-${i}`, title: 'Synthetic bulk record', status: 'want', javdbUrl: `https://javdb.com/v/Perf${i}`, createdAt: 1, updatedAt: 1 });
      await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve();tx.onerror = () => reject(tx.error); });db.close();
    });
    await worker.evaluate(() => {
      const original = IDBObjectStore.prototype.openCursor;(globalThis as any).exactScans = 0;(globalThis as any).restoreExactCursor = () => { IDBObjectStore.prototype.openCursor = original; };
      IDBObjectStore.prototype.openCursor = function (...args: Parameters<IDBObjectStore['openCursor']>) { if (this.name === 'viewedRecords') (globalThis as any).exactScans++;return original.apply(this, args); };
    });
    let elapsed = 0;let scans = 0;
    try {
      const start = Date.now();const result = await send(page, { type: 'SITE_MOVIE:GET_MANY', refs: [ref, ...Array.from({ length: 99 }, (_, i) => ({ ...ref, externalId: `Perf${i}` }))] });elapsed = Date.now() - start;
      expect(result.success, result.error).toBe(true);expect(result.movies).toHaveLength(100);expect(result.movies.every((movie: any) => movie.authority.via === 'same-source')).toBe(true);
      scans = await worker.evaluate(() => (globalThis as any).exactScans);expect(scans).toBe(1);
    } finally { await worker.evaluate(() => { (globalThis as any).restoreExactCursor();delete (globalThis as any).restoreExactCursor;delete (globalThis as any).exactScans; }); }
    await put(page, { ...record, id: 'deleted-alias', deletedAt: 6 });expect(await view(page)).toMatchObject({ identityConflict: true, authority: { kind: 'local' } });
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ legacyRows: 10001, requestedSources: 100, scans, elapsedMs: elapsed, duplicateTombstoneBlocksAutomaticMatch: true }));
  });
});

const relationLock = 'javdb:source-movie-relations';
async function holdRelations(page: Page) {
  await page.evaluate(name => new Promise<void>(resolve => {
    (globalThis as any).relationHold = navigator.locks.request(name, () => new Promise<void>(release => {
      (globalThis as any).releaseRelations = release;
      resolve();
    }));
  }), relationLock);
}
async function releaseRelations(page: Page) {
  await page.evaluate(async () => {
    (globalThis as any).releaseRelations?.();
    await (globalThis as any).relationHold;
    delete (globalThis as any).releaseRelations;
    delete (globalThis as any).relationHold;
  });
}
async function pendingRelations(page: Page) {
  return page.evaluate(async name => (await navigator.locks.query()).pending?.filter(lock => lock.name === name).length ?? 0, relationLock);
}
for (const first of ['import', 'status'] as const) test(`serializes backup and source edits across page/worker with ${first} first`, async ({}, info) => {
  await withBrowser(info, async (page) => {
    const otherId = 'manual-backup-target';
    await put(page, { ...record, id: otherId, javdbUrl: 'https://javdb.com/v/AnotherPage', status: 'want' });
    expect((await view(page)).authority.legacyRecordId).toBe(record.id);
    const backup = { ...sourceBackup(), movieStates: [{ key: siteMovieKey(ref), ref, schemaVersion: 1, status: 'untracked', bindingRevision: 1, legacyRecordId: otherId, updatedAt: 3 }] };
    // 备份写入这一路从独立入口改走完整备份恢复：同一把 javdb:source-movie-relations 锁、同一个补充导入。
    const requests = {
      import: () => send(page, { type: 'restore-from-json', jsonData: JSON.stringify({ sourceLibrary: backup }), ...SOURCE_LIBRARY_ONLY }),
      status: () => send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0, expectedSourceRecordId: record.id }),
    };
    await holdRelations(page);
    let firstResult: Promise<any> | undefined;
    let secondResult: Promise<any> | undefined;
    try {
      firstResult = requests[first]();
      await expect.poll(() => pendingRelations(page)).toBe(1);
      secondResult = requests[first === 'import' ? 'status' : 'import']();
      await expect.poll(() => pendingRelations(page)).toBe(2);
      expect((await get(page)).status).toBe('viewed');
    } finally { await releaseRelations(page); }
    const results = await Promise.all([firstResult!, secondResult!]);
    const imported = results[first === 'import' ? 0 : 1];
    const changed = results[first === 'status' ? 0 : 1];
    expect(imported.success, imported.error).toBe(true);
    expect(changed.success).toBe(first === 'status');
    expect((await get(page)).status).toBe(first === 'status' ? 'want' : 'viewed');
    expect((await get(page, otherId)).status).toBe('want');
    expect(await view(page)).toMatchObject({ bindingRevision: 1, authority: { kind: 'legacy', legacyRecordId: otherId } });
    // A rejected stale command must release its lock so the next current command can finish.
    expect((await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'viewed', expectedBindingRevision: 1 })).success).toBe(true);
    expect((await get(page, otherId)).status).toBe('viewed');
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ first, crossContextLock: true, importedBindingRetained: true, staleEditRejected: first === 'import', subsequentWriteSucceeded: true }));
  });
});

test('refuses source edits and backup imports before writing if cross-context locking is unavailable', async ({}, info) => {
  await withBrowser(info, async (page, worker) => {
    const before = await get(page);
    await worker.evaluate(() => { Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }); });
    try {
      const edit = await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0, expectedSourceRecordId: record.id });
      const backup = { ...sourceBackup(), movieStates: [{ key: siteMovieKey(ref), ref, schemaVersion: 1, status: 'want', bindingRevision: 1, updatedAt: 3 }] };
      const imported = await restoreSourceLibrary(page, backup);
      expect(edit.success).toBe(false);expect(imported.success).toBe(false);
      expect(await get(page)).toEqual(before);expect((await exported(page)).movieStates).toEqual([]);
    } finally { await worker.evaluate(() => { Reflect.deleteProperty(navigator, 'locks'); }); }
    expect((await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0, expectedSourceRecordId: record.id })).success).toBe(true);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ missingLocksRejected: true, noBusinessWrites: true, retryAfterRecovery: true }));
  });
});
