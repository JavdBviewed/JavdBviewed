/**
 * @file sourceLibraryBackupWriteDrift.test.ts
 * @description 漂移闸（从写入点/类型推导，不再只锁合成夹具）：把六张表**实际写入点能产出的键面**
 *   逐条跑出来，与备份校验的放行清单做差集；「代码会写但清单没放」当场红。
 * @module tests/extension
 *
 * 为什么要有这个文件：sourceLibraryBackup.ts:21 的注释本来就要求「字段必须同批同步」，
 * 但原漂移闸只拿 buildInheritedRow 的合成夹具对表——其它写入点（三种写请求、旧库写桥、
 * 云下行、来源五段）加了字段不会红。这里改成跑真实函数拿键面。
 *
 * 同时锁住两件事：
 * - 写入点产出的键 ⊆ 放行清单（少一个放行键就红）；
 * - 云下行是**唯一不受类型约束的写入口**（payload 整条覆盖、不裁键），所以它的键面必须被
 *   显式钉住：一旦有人给 SiteMovieRecord 加字段而忘了同步白名单，这条会指出是这条路把它写进去的。
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SITE_MOVIE_BACKUP_OPTIONAL_KEYS, validateSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
import { buildInheritedRow } from '../../apps/extension/src/features/siteData/legacyInheritance';
import { siteMovieKey, type SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
import { initialLocalMovie, changeLocalMovieChoice } from '../../apps/extension/src/features/workMetadata/automaticMovieState';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { changeSubscription, startScan, advanceScan, mergeDiscovery, changeDiscoveryState } from '../../apps/extension/src/features/sourceSubscriptions/state';
import { writeNativeFavorite } from '../../apps/extension/src/features/workMetadata/nativeFavoriteWrite';
import { parseNativeWriteJournalEntry } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { VideoRecord } from '../../apps/extension/src/types';

const REQUIRED_STATE = ['key', 'schemaVersion', 'ref', 'status', 'updatedAt', 'bindingRevision'];

/** 备份侧在 version:6 下真正放行的 movieStates 键（sv1 档与 sv2 档）。 */
function stateAllowed(schemaVersion: 1 | 2): Set<string> {
  const keys = new Set<string>([...REQUIRED_STATE, ...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.base]);
  for (const [gate, gateKeys] of Object.entries(SITE_MOVIE_BACKUP_OPTIONAL_KEYS.byVersion)) {
    if (6 >= Number(gate)) for (const key of gateKeys) keys.add(key);
  }
  if (schemaVersion === 2) for (const key of SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only) keys.add(key);
  return keys;
}
function drift(written: Iterable<string>, allowed: ReadonlySet<string>): string[] {
  return [...new Set(written)].filter(key => !allowed.has(key)).sort();
}

const refBus = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const refDb = { siteId: 'javdb', kind: 'movie' as const, externalId: 'ABC123' };

function shell(version: number, movieStates: unknown[]): Record<string, unknown> {
  return {
    format: 'javdb-source-library', version, exportedAt: 1700000000000, movieStates,
    sourceHeads: [], sourceObservations: [], ...(version >= 2 ? { sourceSubscriptions: [], sourceWorks: [] } : {}),
    ...(version >= 6 ? { nativeWriteJournal: [] } : {}),
  };
}

/** 最大填充旧库行（继承与写桥能消费到的字段全给上）。 */
function maximalLegacy(): VideoRecord {
  return {
    id: 'ABC-001', title: '標題一号', status: 'viewed', videoCode: 'ABC-001',
    tags: ['T1'], userTags: ['U1'], userNotes: '备注一', userRating: 8, actors: ['演员甲'],
    categories: ['g1'], listIds: ['L1'], isFavorite: true, favoritedAt: 1600000000000,
    mediaStateOverrides: { inLibrary: true, realWatched: false },
    sourceType: 'emby', sourceId: 'e-1', positionMs: 1000, durationMs: 9000, completed: false,
    createdAt: 1500000000000, updatedAt: 1600000100000,
  } as VideoRecord;
}

describe('d1. movieStates 写入点键面 ⊆ 放行清单', () => {
  const created = Object.keys(initialLocalMovie(refBus));
  const previous: SiteMovieRecord = { key: siteMovieKey(refBus), schemaVersion: 1, ref: refBus, status: 'untracked', updatedAt: 0, bindingRevision: 0 };
  const statusWrite = Object.keys(changeLocalMovieChoice(previous, { type: 'SITE_MOVIE:SET_STATUS', ref: refBus, status: 'viewed', expectedBindingRevision: 0, title: '甲', categories: ['g1'] }, 1700000000001));
  const favoriteWrite = Object.keys(changeLocalMovieChoice(previous, { type: 'SITE_MOVIE:SET_FAVORITE', ref: refBus, isFavorite: true, expectedBindingRevision: 0, title: '甲', categories: ['g1'] }, 1700000000001));
  const listWrite = Object.keys(changeLocalMovieChoice(previous, { type: 'SITE_MOVIE:SET_LIST', ref: refBus, listId: 'L1', included: true, expectedBindingRevision: 0, title: '甲', categories: ['g1'] }, 1700000000001));
  const inherited = Object.keys(buildInheritedRow(maximalLegacy(), 'ABC-001', 1600000900000) as unknown as Record<string, unknown>);

  it('d1a 初始行/三种写请求产出的键全部被 sv1 档放行', () => {
    const written = [...created, ...statusWrite, ...favoriteWrite, ...listWrite];
    expect(drift(written, stateAllowed(1)), `写入点产出但白名单未放行：${drift(written, stateAllowed(1)).join(', ')}`).toEqual([]);
  });
  it('d1b 继承行产出的键全部被 sv2 档放行', () => {
    expect(drift(inherited, stateAllowed(2))).toEqual([]);
  });
  it('d1b.1 继承旧库重复类别时只保留首次出现项，且不修改旧记录', () => {
    const legacy = { ...maximalLegacy(), categories: ['VR', '巨乳', 'VR', '美臀'] };
    const row = buildInheritedRow(legacy, 'ABC-001', 1600000900000);
    expect(row.categories).toEqual(['VR', '巨乳', '美臀']);
    expect(legacy.categories).toEqual(['VR', '巨乳', 'VR', '美臀']);
  });
  it('d1c 跑真实函数产出的行能被备份接受（不是拿夹具自证）', () => {
    const rows = [
      changeLocalMovieChoice(previous, { type: 'SITE_MOVIE:SET_LIST', ref: refBus, listId: 'L1', included: true, expectedBindingRevision: 0, title: '甲', categories: ['g1'] }, 1700000000001),
      buildInheritedRow({ ...maximalLegacy(), id: 'OTHER-999' }, 'OTHER-999', 1600000900000),
    ];
    expect(() => validateSourceLibraryBackup(shell(6, rows))).not.toThrow();
  });
  it('d1d SiteMovieRecord 接口声明的键全部被放行（加字段忘同步白名单当场红）', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'apps/extension/src/shared/protocols/siteMovie.ts'), 'utf8');
    const body = /export interface SiteMovieRecord \{([\s\S]*?)\n\}/.exec(source);
    expect(body, 'SiteMovieRecord 接口形状变了，漂移闸要同步调整').not.toBeNull();
    const declared = [...(body?.[1] ?? '').matchAll(/^\s{2}([a-zA-Z]+)\??:/gm)].map(match => match[1]);
    expect(declared.length).toBeGreaterThan(20);
    const all = new Set([...stateAllowed(1), ...stateAllowed(2)]);
    expect(drift(declared, all), `接口声明了但白名单未放行：${drift(declared, all).join(', ')}`).toEqual([]);
  });
});

describe('d2. 旧库写桥与云下行：不受类型约束的两条写入路径', () => {
  it('d2a 旧库写桥跟进行的键面仍 ⊆ sv2 放行清单', async () => {
    const put: Record<string, unknown>[] = [];
    vi.doMock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({
      openMultisiteDatabase: async () => ({
        transaction: () => ({
          objectStore: () => ({
            get: async () => buildInheritedRow(maximalLegacy(), 'ABC-001', 1600000900000),
            put: async (row: Record<string, unknown>) => { put.push(row); },
            delete: async () => undefined,
            openCursor: async () => null,
          }),
          done: Promise.resolve(),
        }),
      }),
    }));
    const bridge = await import('../../apps/extension/src/features/siteData/legacyWriteBridge');
    await bridge.legacyInheritOnPatched({ id: 'ABC-001', status: 'viewed', isFavorite: false, favoritedAt: 1700000000000 } as VideoRecord);
    expect(put).toHaveLength(1);
    expect(drift(Object.keys(put[0] ?? {}), stateAllowed(2))).toEqual([]);
    vi.doUnmock('../../apps/extension/src/platform/storage/multisiteDatabase');
  });

  it('d2b 云下行整条覆盖、不裁键：payload 里的陌生键会被原样写进 movieStates', async () => {
    const written: Record<string, unknown>[] = [];
    const ref = refBus;
    vi.doMock('../../apps/extension/src/platform/storage/siteMovieStore', () => ({
      readSiteMovie: async () => undefined,
      updateSiteMovie: async (_ref: unknown, mutate: (previous: SiteMovieRecord | undefined) => SiteMovieRecord) => {
        const row = mutate(undefined) as unknown as Record<string, unknown>;
        written.push(row);
        return row as unknown as SiteMovieRecord;
      },
      deleteSiteMovieRow: async () => true,
      closeSiteMovieStore: async () => undefined,
      scanSiteMovieRecords: async () => ({ records: [], hasMore: false }),
    }));
    const store = await import('../../apps/extension/src/features/cloudSync/extensionEntityStore');
    const payload = { key: siteMovieKey(ref), schemaVersion: 1, ref, status: 'viewed', updatedAt: 200, bindingRevision: 1, someFutureField: 1 };
    await store.createExtensionEntityStore().applyRemote([{ id: siteMovieKey(ref), type: 'site_movie', revision: 1, updatedAt: 200, payload } as never]);
    expect(written).toHaveLength(1);
    // 这条断言记录的是**事实**而非愿望：下行不做键裁剪，所以陌生键能落库，进而被逐字导出、被白名单拒。
    expect(Object.keys(written[0] ?? {})).toContain('someFutureField');
    expect(drift(Object.keys(written[0] ?? {}), stateAllowed(1))).toEqual(['someFutureField']);
    expect(() => validateSourceLibraryBackup(shell(6, [written[0]]))).toThrow(/不认识的项|someFutureField/);
    vi.doUnmock('../../apps/extension/src/platform/storage/siteMovieStore');
  });
});

describe('d3. 来源五段：写入点键面 ⊆ 校验放行清单', () => {
  const sourceInput = {
    ref: refBus, sourceUrl: 'https://www.javbus.com/ABC-001', localeHint: 'und',
    fields: { code: { value: 'ABC-001', coverage: 'complete' as const }, title: { value: 'Complete title', coverage: 'complete' as const }, coverUrl: { value: 'https://www.javbus.com/cover.jpg', coverage: 'complete' as const } },
  };
  const headAllowed = new Set(['key', 'schemaVersion', 'ref', 'sourceUrl', 'localeHint', 'fields', 'revision', 'observedAt', 'signature', 'identity']);
  const observationAllowed = new Set(['key', 'headKey', 'revision', 'observedAt', 'input']);
  const subscriptionAllowed = new Set(['key', 'schemaVersion', 'ref', 'name', 'url', 'revision', 'enabled', 'createdAt', 'updatedAt', 'removedAt', 'lastCheckedAt', 'scan']);
  const workAllowed = new Set(['key', 'schemaVersion', 'movie', 'sources', 'discoveredAt', 'updatedAt', 'isRead', 'isHidden', 'stateRevision', 'stateChoices']);
  const journalAllowed = new Set(['id', 'siteId', 'origin', 'ref', 'target', 'intent', 'at', 'result', 'reason']);

  it('d3a 来源头由 advanceSourceMovie 产出，键面 ⊆ 放行清单', () => {
    const head = advanceSourceMovie(undefined, sourceInput as never, 1700000000000);
    expect(head).toBeDefined();
    expect(drift(Object.keys(head ?? {}), headAllowed)).toEqual([]);
    const again = advanceSourceMovie(head, { ...sourceInput, fields: { title: { value: 'Changed', coverage: 'complete' } } } as never, 1700000000001);
    expect(drift(Object.keys(again ?? {}), headAllowed)).toEqual([]);
  });
  it('d3b 订阅三个写入口的键面 ⊆ 放行清单', () => {
    const actor = { siteId: 'javbus', kind: 'actor' as const, externalId: 'A1' };
    const created = changeSubscription(undefined, { ref: actor, name: '演员', url: 'https://www.javbus.com/A1', enabled: true, removed: false, expectedRevision: 0 }, 1700000000000);
    const scanning = startScan(created, created.revision, 'run-1', true, 1700000000001);
    const advanced = advanceScan(scanning, scanning.revision, 'run-1', 'https://www.javbus.com/A1', undefined, 1700000000002);
    for (const row of [created, scanning, advanced]) expect(drift(Object.keys(row), subscriptionAllowed)).toEqual([]);
  });
  it('d3c 发现合入与逐维状态的键面 ⊆ 放行清单', () => {
    const actor = { siteId: 'javbus', kind: 'actor' as const, externalId: 'A1' };
    const subscription = changeSubscription(undefined, { ref: actor, name: '演员', url: 'https://www.javbus.com/A1', enabled: true, removed: false, expectedRevision: 0 }, 1700000000000);
    const merged = mergeDiscovery(undefined, subscription, sourceInput as never, 1700000000001);
    const toggled = changeDiscoveryState(merged, 'isRead', true, merged.stateRevision, 1700000000002);
    for (const row of [merged, toggled]) expect(drift(Object.keys(row), workAllowed)).toEqual([]);
  });
  it('d3d 原站写日志由 writeNativeFavorite 产出，键面 ⊆ 放行清单', async () => {
    const doc = {
      location: { origin: 'https://www.javbus.com' },
      querySelector: (selector: string) => selector === '.info .mypointer'
        ? { getAttribute: () => 'ABC-001' }
        : { value: 'synthetic-token' },
    } as unknown as Document;
    const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ act: 'add', token: 'rotated' }) }) as unknown as typeof fetch;
    const outcome = await writeNativeFavorite(refBus, { doc, fetchImpl, origin: 'https://www.javbus.com', now: () => 1700000000000, newId: () => 'a1b2c3d4-e5f6-0708-090a-b1c2d3e4f506' });
    expect(outcome.kind).toBe('sent');
    if (outcome.kind !== 'sent') return;
    expect(drift(Object.keys(outcome.entry), journalAllowed)).toEqual([]);
    expect(() => parseNativeWriteJournalEntry(outcome.entry)).not.toThrow();
  });
});

describe('d4. 导入侧逐字落回，不静默丢字段', () => {
  it('d4a 通过校验的继承行整条落库，键面与值都不丢', async () => {
    const added: Array<[string, unknown]> = [];
    // jsdom 没有 Web Locks；导入前的跨页锁直接放行（不影响"落库整行"这一条要验的东西）。
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_name: string, _opts: unknown, work: () => Promise<unknown>) => work() } });
    vi.doMock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({
      openMultisiteDatabase: async () => ({
        transaction: () => ({
          objectStore: (name: string) => ({
            getKey: async () => undefined,
            add: async (row: unknown) => { added.push([name, structuredClone(row)]); },
          }),
          done: Promise.resolve(),
        }),
      }),
    }));
    vi.doMock('../../apps/extension/src/features/cloudSync/enqueueLocalChange', () => ({ scheduleEnqueue: (run: () => unknown) => run(), enqueueSiteMovieChanges: () => undefined, enqueueSiteMovieChange: () => undefined, enqueueNativeWriteJournalChange: () => undefined }));
    const store = await import('../../apps/extension/src/platform/storage/sourceBackupStore');
    const row = buildInheritedRow(maximalLegacy(), 'ABC-001', 1600000900000);
    expect(() => validateSourceLibraryBackup(shell(6, [row]))).not.toThrow();
    await store.importSourceLibraryBackup(shell(6, [row]) as never);
    const states = added.filter(([name]) => name === 'movieStates').map(([, value]) => value);
    expect(states).toHaveLength(1);
    expect(JSON.parse(JSON.stringify(states[0]))).toEqual(JSON.parse(JSON.stringify(row)));
    expect(drift(Object.keys((states[0] ?? {}) as Record<string, unknown>), stateAllowed(2))).toEqual([]);
    vi.doUnmock('../../apps/extension/src/platform/storage/multisiteDatabase');
    vi.doUnmock('../../apps/extension/src/features/cloudSync/enqueueLocalChange');
  });
});
