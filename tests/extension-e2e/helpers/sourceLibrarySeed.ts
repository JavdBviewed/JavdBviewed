/**
 * @file sourceLibrarySeed.ts
 * @description 真浏览器用例的来源数据注入与回读：注入直写 IndexedDB，回读走完整备份采集
 * @module tests/extension-e2e/helpers
 *
 * 立约原因（12-07 删除「来源资料」页第一阶段）：原先这些用例靠
 * `SOURCE_BACKUP:IMPORT` / `SOURCE_BACKUP:EXPORT` 这对消息往本机塞来源数据、再把落库结果读回来。
 * 那对消息是「来源资料」页的文件备份入口专用，入口随页删除后就不再存在，
 * 而用例真正要验的是订阅、发现、关联、收藏这些**留下来的**功能。
 *
 * 所以这里换成两条不依赖被删入口的通道：
 * - 注入：直接开 `javdb_multisite_v1` 写六张表，逐键"已有就保留、缺失才补"，
 *   与 `importSourceLibraryBackup` 的补充语义一致（同样的键判定、同样的观察链只随新 head 落库）；
 *   不经任何消息，因此与界面存在与否彻底解耦。
 * - 回读：走仍然在产品里的完整备份采集 `collect-backup-data`，取它内嵌的 `sourceLibrary` 段。
 *   这一段由 `readSourceLibraryBackup()` 生成，与当初独立导出文件同源，
 *   `format`/`version`/`exportedAt` 与六张表的真实内容都仍在测量范围内。
 *
 * 注意：注入不再触发扩展自身的 `SITE_MOVIE:CHANGED` 广播（那是消息入口的副作用）。
 * 用例若要在注入后看到界面变化，本来就得刷新或重新进入页面 —— 原先也依赖同一件事，
 * 因为入口页导入成功后自己会重查一次。
 */
import { expect, type Page } from '@playwright/test';

/**
 * 与 `apps/extension/src/platform/storage/multisiteDatabase.ts` 同形的建库/迁移步骤。
 * 只在建库或库版本落后时才会走到；产品侧一旦加版本或改索引，这里必须同步，
 * 否则要么建出一张产品迁移会拒绝的库（`createObjectStore` 撞已存在的表 → 版本事务中止），
 * 要么被下面的版本断言当场拦下。
 */
const DB_VERSION = 8;

type SeedInput = {
  movieStates?: unknown[];
  sourceHeads?: unknown[];
  sourceObservations?: Array<{ headKey?: string }>;
  sourceSubscriptions?: unknown[];
  sourceWorks?: unknown[];
  nativeWriteJournal?: unknown[];
};

export type SeedSummary = {
  addedStates: number;
  keptStates: number;
  addedSources: number;
  keptSources: number;
  addedObservations: number;
  addedSubscriptions: number;
  keptSubscriptions: number;
  addedWorks: number;
  keptWorks: number;
  addedJournal: number;
  keptJournal: number;
};

/**
 * 把一份来源数据按"只补缺"写进本机新站点库。
 * 失败即抛，调用处的判据保持"注入必须成功"这一条。
 */
export async function seedSourceLibrary(page: Page, backup: SeedInput): Promise<SeedSummary> {
  const result = await page.evaluate(request => new Promise(resolve => {
    const open = new Promise<IDBDatabase>((resolveOpen, rejectOpen) => {
      const req = indexedDB.open('javdb_multisite_v1', 8);
      req.onupgradeneeded = event => {
        const db = req.result;
        const oldVersion = event.oldVersion;
        const tx = req.transaction!;
        if (oldVersion < 1) db.createObjectStore('movieStates', { keyPath: 'key' });
        if (oldVersion < 2) {
          db.createObjectStore('sourceHeads', { keyPath: 'key' });
          db.createObjectStore('sourceObservations', { keyPath: 'key' }).createIndex('by-head', 'headKey');
        }
        if (oldVersion < 3) { db.createObjectStore('sourceSubscriptions', { keyPath: 'key' }); db.createObjectStore('sourceWorks', { keyPath: 'key' }); }
        if (oldVersion < 4) {
          tx.objectStore('movieStates').createIndex('by-legacy', 'legacyRecordId');
          tx.objectStore('sourceHeads').createIndex('by-ref', ['ref.siteId', 'ref.kind', 'ref.externalId']);
        }
        if (oldVersion < 5) tx.objectStore('sourceHeads').createIndex('by-identity-code', ['identity.scheme', 'identity.code']);
        if (oldVersion < 6) tx.objectStore('movieStates').createIndex('by-source-target', ['sourceTarget.siteId', 'sourceTarget.kind', 'sourceTarget.externalId']);
        if (oldVersion < 7) db.createObjectStore('nativeWriteJournal', { keyPath: 'id' });
      };
      req.onsuccess = () => resolveOpen(req.result);
      req.onerror = () => rejectOpen(req.error);
      req.onblocked = () => rejectOpen(new Error('本机新站点库正被其它连接占着版本升级'));
    });
    void (async () => {
      try {
        const db = await open;
        if (db.version !== 8) { db.close(); resolve({ ok: false, error: `本机新站点库版本是 ${db.version}，与用例建库的 8 不一致（产品侧升过版本，这里要同步）` }); return; }
        const names = ['movieStates', 'sourceHeads', 'sourceObservations', 'sourceSubscriptions', 'sourceWorks', 'nativeWriteJournal'];
        const missing = names.filter(name => !db.objectStoreNames.contains(name));
        if (missing.length) { db.close(); resolve({ ok: false, error: `本机新站点库缺少表：${missing.join(', ')}` }); return; }
        const tx = db.transaction(names, 'readwrite');
        const summary = { addedStates: 0, keptStates: 0, addedSources: 0, keptSources: 0, addedObservations: 0, addedSubscriptions: 0, keptSubscriptions: 0, addedWorks: 0, keptWorks: 0, addedJournal: 0, keptJournal: 0 };
        const has = (store: string, key: IDBValidKey) => new Promise<IDBValidKey | undefined>(res => {
          const req = tx.objectStore(store).getKey(key); req.onsuccess = () => res(req.result); req.onerror = () => res(undefined);
        });
        const keyOf = (row: Record<string, unknown>) => row.key as IDBValidKey;
        for (const row of request.movieStates as Record<string, unknown>[]) {
          if (await has('movieStates', keyOf(row)) !== undefined) summary.keptStates++;
          else { tx.objectStore('movieStates').add(row); summary.addedStates++; }
        }
        const addedHeads = new Set<string>();
        for (const row of request.sourceHeads as Record<string, unknown>[]) {
          if (await has('sourceHeads', keyOf(row)) !== undefined) summary.keptSources++;
          else { tx.objectStore('sourceHeads').add(row); addedHeads.add(String(keyOf(row))); summary.addedSources++; }
        }
        for (const row of request.sourceObservations as Record<string, unknown>[]) {
          if (!addedHeads.has(String(row.headKey))) continue;
          tx.objectStore('sourceObservations').add(row); summary.addedObservations++;
        }
        for (const row of request.sourceSubscriptions as Record<string, unknown>[]) {
          if (await has('sourceSubscriptions', keyOf(row)) !== undefined) summary.keptSubscriptions++;
          else { tx.objectStore('sourceSubscriptions').add(row); summary.addedSubscriptions++; }
        }
        for (const row of request.sourceWorks as Record<string, unknown>[]) {
          if (await has('sourceWorks', keyOf(row)) !== undefined) summary.keptWorks++;
          else { tx.objectStore('sourceWorks').add(row); summary.addedWorks++; }
        }
        for (const row of request.nativeWriteJournal as Record<string, unknown>[]) {
          if (await has('nativeWriteJournal', row.id as IDBValidKey) !== undefined) summary.keptJournal++;
          else { tx.objectStore('nativeWriteJournal').add(row); summary.addedJournal++; }
        }
        await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
        db.close();
        resolve({ ok: true, summary });
      } catch (error) { resolve({ ok: false, error: error instanceof Error ? error.message : String(error) }); }
    })();
  }), {
    movieStates: backup.movieStates ?? [],
    sourceHeads: backup.sourceHeads ?? [],
    sourceObservations: backup.sourceObservations ?? [],
    sourceSubscriptions: backup.sourceSubscriptions ?? [],
    sourceWorks: backup.sourceWorks ?? [],
    nativeWriteJournal: backup.nativeWriteJournal ?? [],
  } as Record<string, unknown[]>);
  const verdict = result as { ok: boolean; error?: string; summary?: SeedSummary };
  expect(verdict.ok, `来源数据注入失败：${verdict.error ?? '未知原因'}`).toBe(true);
  return verdict.summary as SeedSummary;
}

/**
 * 回读本机来源资料：取完整备份里内嵌的来源段（与已删除的独立导出文件同源）。
 * 断言面与原 `SOURCE_BACKUP:EXPORT` 完全一致：`format`/`version`/`exportedAt` + 六张表数组。
 */
export async function readSourceLibrary(page: Page): Promise<any> {
  const response = await page.evaluate(request => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(request, result => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result));
  }), { type: 'collect-backup-data' });
  expect(response?.success, `完整备份采集失败：${response?.error ?? '未知原因'}`).toBe(true);
  const section = response?.data?.sourceLibrary;
  expect(section, '完整备份里没有来源资料段：核心数据范围被关闭或采集失败').toBeTruthy();
  return section;
}

/**
 * 只恢复来源资料这一段、其余类别全部关掉的完整备份恢复参数。
 * 用例原先用独立导入入口，12-07 起改走这条仍在产品里的入口。
 */
export const SOURCE_LIBRARY_ONLY = {
  categories: {
    settings: false, userProfile: false, viewed: false, actors: false, newWorks: false,
    lists: false, magnets: false, logs: false, magnetPushLogs: false, importStats: false, sourceLibrary: true,
  },
};

/** 走完整备份恢复入口补导入来源资料（在后台执行，与用例注入的存储故障同一侧）。 */
export async function restoreSourceLibrary(page: Page, backup: unknown): Promise<any> {
  return page.evaluate(request => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(request, result => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result));
  }), { type: 'restore-from-json', jsonData: JSON.stringify({ sourceLibrary: backup }), ...SOURCE_LIBRARY_ONLY });
}

/**
 * 读扩展收藏清单。12-07「来源资料」页那段汇总视图随页删除后，
 * 用例改按同一条 SITE_MOVIE:QUERY_FAVORITES 消息取数——消息与分页游标本身没动。
 */
export async function queryExtensionFavorites(page: Page, after?: string): Promise<any> {
  const response = await page.evaluate(request => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(request, result => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result));
  }), { type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25, ...(after ? { after } : {}) });
  expect(response?.success, `扩展收藏读取失败：${response?.error ?? '未知原因'}`).toBe(true);
  return response.page;
}
