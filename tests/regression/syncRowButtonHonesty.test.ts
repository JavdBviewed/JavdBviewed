/**
 * @file syncRowButtonHonesty.test.ts
 * @description 数据同步页单站视图的行级按钮诚实锁：行名与实际执行者同源，对不上执行者的行不许有按钮
 * @module tests/regression
 *
 * 立约原因（12-08）：`buildSiteContentRows` 给每一行都标了「可点」，`siteSyncView` 就每行画一枚「同步」，
 * 而 `dashboard/tabs/sync.ts` 的 `syncContent` 当时只把行名拼进提示文案，动作一律走站点级——
 * 点「演员库」实际拉的是已观看 + 想看。界面说做 A、机器做 B，就是名字骗人。
 *
 * 修法是一个出处：`syncRowExecutors.ts` 那张表同时决定
 *  ① 这一行画不画按钮（`siteSyncModel.buildSiteContentRows` 读它）
 *  ② 点了做什么（`dashboard/tabs/sync.ts` 的 `syncContent` 读它）
 * 所以「行名说做 A、机器做 B」在这条链上写不出来。
 *
 * 当前口径（站点级主按钮取消后）：
 * - JavDB「演员库」→ `sync-requested` 的 `actors`；
 * - JavDB「番号库」→ `sync-requested` 的 `all`（已观看 + 想看）；
 * - StripChat「演员库」→ 直接复用 `runStripchatFollowRound`，不伪造 `sync-requested`；
 * - 其余站点 / 其余行没有现成流程，不画按钮，行尾写清在哪儿做。
 *
 * 判定是源码文本级 + 现成表引用的，因此拦得住「行名与表脱钩」「登记一个没有实现的执行者」
 * 「灰按钮写回来」「模型里硬编码可点」「另开第二条消息名」这几类翻车写法。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SYNC_ROW_EXECUTORS,
  SYNC_ROW_NO_BUTTON_NOTE,
  canSyncRow,
  resolveSyncRowExecutor,
} from '../../apps/extension/src/apps/dashboard/pages/dataSync/syncRowExecutors';
import { buildSiteContentRows } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';
import { SYNC_OPTIONS } from '../../apps/extension/src/dashboard/config/syncConfig';

const root = process.cwd();
const EXECUTORS_SOURCE = 'apps/extension/src/apps/dashboard/pages/dataSync/syncRowExecutors.ts';
const MODEL_SOURCE = 'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel.ts';
const VIEW_SOURCE = 'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts';
const TAB_SOURCE = 'apps/extension/src/dashboard/tabs/sync.ts';

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 与界面同一份入参形状：只给到 buildSiteContentRows 需要的字段。 */
function entry(siteId: string, dataKinds: readonly string[]) {
  return {
    siteId,
    registered: true,
    dataKinds,
    hasUploadableSession: true,
    actorCount: 10,
    movieCount: 20,
    lastSyncAt: null,
    sessionPresence: null,
  };
}

const model = () => ({ sites: [], autoSync: { enabled: false, intervalMinutes: 0 }, lastFailure: null, now: 0 });

describe('数据同步页 · 执行者表与界面行名同源', () => {
  it('界面画出的每一行，不画按钮的说明表里都有登记（不漏行）', () => {
    const names = buildSiteContentRows(
      entry('javdb', ['video', 'newWork', 'enhancedData']),
      model() as never,
    ).map(row => row.name);
    expect(names).toEqual(['演员库', '番号库', '新作品队列', '增强信息']);
    for (const name of names) {
      expect(Object.prototype.hasOwnProperty.call(SYNC_ROW_NO_BUTTON_NOTE, name), `${name} 没有行尾说明登记`)
        .toBe(true);
    }
  });

  it('执行者表里的每一项都指向界面真会画出的站点与行（不养野键）', () => {
    for (const executor of SYNC_ROW_EXECUTORS) {
      const drawn = buildSiteContentRows(
        entry(executor.siteId, executor.siteId === 'javdb' ? ['video', 'newWork', 'enhancedData'] : []),
        model() as never,
      ).map(row => row.name);
      expect(drawn.includes(executor.row), `${executor.id} 指向不存在的行 ${executor.row}`).toBe(true);
    }
    for (const key of Object.keys(SYNC_ROW_NO_BUTTON_NOTE)) {
      expect(
        buildSiteContentRows(
          entry('javdb', ['video', 'newWork', 'enhancedData']),
          model() as never,
        ).some(row => row.name === key),
        `不画按钮说明里的键 "${key}" 不是界面会画的行名`,
      ).toBe(true);
    }
  });

  it('每个执行者要么登记 syncType，要么登记 directFlow（二选一）', () => {
    for (const executor of SYNC_ROW_EXECUTORS) {
      const hasSyncType = typeof executor.syncType === 'string';
      const hasDirect = typeof executor.directFlow === 'string';
      expect(hasSyncType !== hasDirect, `${executor.id} 必须且只能登记一种执行方式`).toBe(true);
    }
  });
});

describe('数据同步页 · 登记出来的执行者必须真能跑', () => {
  it('登记 syncType 的执行者都落在现成同步类型与工厂分支上', () => {
    const known = new Set(SYNC_OPTIONS.map(option => option.type));
    const factory = readSource('apps/extension/src/dashboard/dataSync/syncers/index.ts');
    for (const executor of SYNC_ROW_EXECUTORS) {
      if (!executor.syncType) continue;
      expect(known.has(executor.syncType), `${executor.id} 登记的 ${executor.syncType} 不在现成同步类型里`)
        .toBe(true);
      expect(factory, `SyncManagerFactory 没有 ${executor.syncType} 这一支`).toContain(`case '${executor.syncType}'`);
    }
    // actors 靠 actorSync，all 靠 allSync：链断在这儿，行名立刻变成第二套谎话
    expect(fs.existsSync(path.resolve(root, 'apps/extension/src/dashboard/dataSync/syncers/actorSync.ts'))).toBe(true);
    expect(fs.existsSync(path.resolve(root, 'apps/extension/src/dashboard/dataSync/syncers/allSync.ts'))).toBe(true);
  });

  it('StripChat 的行级流程直接复用 runStripchatFollowRound，不伪造 sync-requested', () => {
    const executor = resolveSyncRowExecutor('stripchat', '演员库');
    expect(executor?.directFlow).toBe('stripchatFollowRound');
    expect(executor?.syncType).toBeUndefined();
    const tab = readSource(TAB_SOURCE);
    expect(tab, 'StripChat 行级流程丢了直连表').toContain('DIRECT_ROW_FLOW_HANDLERS[executor.directFlow]');
    expect(tab).toContain('stripchatFollowRound: async () =>');
    expect(tab).toContain('runStripchatFollowRound');
  });

  it('actors 这条流程写的确实是演员库那张表（行名与写入对象对得上）', () => {
    const service = readSource('apps/extension/src/features/actors/actorSync.ts');
    expect(service, 'actorSync 不再把记录写成 javdb 来源，行尾计数就对不上它拉的东西')
      .toContain("source: 'javdb'");
  });
});

describe('数据同步页 · 派发只能按行走', () => {
  it('syncContent 读执行者表派发，不再一律走站点级', () => {
    const tab = readSource(TAB_SOURCE);
    expect(tab, 'tabs/sync.ts 不再引用执行者表：行名又只剩装饰作用').toContain('resolveSyncRowExecutor');
    expect(tab).toContain('dispatchSyncType(syncType)');
    // 12-08 的原始缺陷写法，一个字都不许回来
    expect(tab, '行名进文案、动作走站点级 = 点演员库拉已观看+想看，这条不许复活')
      .not.toMatch(/syncContent:\s*async\s*\(siteId,\s*rowName\)\s*=>\s*`\$\{rowName\}：\$\{await syncSite\(siteId\)\}`/);
    expect(tab, '站点级主按钮/站点级动作已经移除，不许写回来').not.toContain('sync-site');
  });

  it('行级执行者与旧口径一致：JavDB 演员库 actors、番号库 all，StripChat 演员库直连', () => {
    expect(resolveSyncRowExecutor('javdb', '演员库')?.syncType).toBe('actors');
    expect(resolveSyncRowExecutor('javdb', '番号库')?.syncType).toBe('all');
    expect(resolveSyncRowExecutor('stripchat', '演员库')?.directFlow).toBe('stripchatFollowRound');
    expect(canSyncRow('javdb', '演员库')).toBe(true);
    expect(canSyncRow('javdb', '番号库')).toBe(true);
    expect(canSyncRow('stripchat', '演员库')).toBe(true);
    for (const name of ['新作品队列', '增强信息']) {
      expect(canSyncRow('javdb', name), `${name} 没有按这一站单独做的现成流程，不该有按钮`).toBe(false);
    }
    expect(canSyncRow('javbus', '演员库')).toBe(false);
    expect(canSyncRow('javbus', '番号库')).toBe(false);
  });

  it('行级派发共用同一个 sync-requested 出口，不另开消息名', () => {
    const tab = readSource(TAB_SOURCE);
    const dispatches = tab.match(/new CustomEvent\('([a-z-]+)'/g) ?? [];
    const syncDispatches = tab.match(/CustomEvent\('sync-requested'/g) ?? [];
    expect(syncDispatches.length, 'sync-requested 的派发应当集中在一个 dispatchSyncType 里').toBeLessThanOrEqual(1);
    expect(tab).toContain("new CustomEvent('sync-requested', { detail: { type } })");
    for (const raw of dispatches) {
      expect(raw, '行级派发不许新增消息名').toMatch(/sync-requested/);
    }
  });
});

describe('数据同步页 · 没有按钮的行要说人话', () => {
  it('模型只通过 canSyncRow 判可点，不另写一份常量', () => {
    const modelSource = readSource(MODEL_SOURCE);
    expect(modelSource, 'siteSyncModel 必须问执行者表，不许自己硬编码哪一行可点').toContain('canSyncRow(entry.siteId, name)');
    expect(modelSource).toContain("from './syncRowExecutors'");
    expect(modelSource, 'actionable 这份第二出处已经删掉，不许写回来').not.toMatch(/^\s*actionable:/m);
  });

  it('对不上执行者的行：不画按钮也不画灰按钮，只写那句人话', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view, '行级按钮的开关必须读模型的 hasOwnSync').toContain('row.hasOwnSync && canSync');
    expect(view, '灰按钮（disabled 的「同步」）等于换一个形状继续骗人').not.toMatch(/disabled[^>]*>同步</);
    expect(view).toContain('row.handledElsewhere');
    expect(view).toContain('sync-row-handled');
  });

  it('站点级主按钮已经移除，容器底部只留说明文字；获取登录态在站点头部且不置灰', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view).not.toContain('data-sync-action="sync-site"');
    expect(view).not.toContain('sitePullActionLabel');
    expect(view).not.toContain('sync-site-container-note');
    expect(view).toContain('sync-site-container-actions');
    const fetchButtons = view.match(/<button[^>]*data-sync-action="fetch-session"[\s\S]*?<\/button>/g) ?? [];
    expect(fetchButtons.length, '找不到「获取登录态」按钮').toBeGreaterThan(0);
    for (const button of fetchButtons) {
      expect(button, '「获取登录态」置灰了：登记没登记都要点一下才听得到回话').not.toContain('disabled');
      expect(button, '「获取登录态」应放站点头部并醒目显示').toContain('sync-site-head-fetch');
    }
  });

  it('每一句"在哪儿做"都非空、不含实现词，也不再出现「跟着上面那一次」', () => {
    const banned = ['墓碑', '软删除', '幂等', 'LWW', '落库', '出件', '收口', '闭环', '拉齐', '对齐口径', 'dry-run', 'entity'];
    for (const [name, note] of Object.entries(SYNC_ROW_NO_BUTTON_NOTE)) {
      expect(note.trim(), `${name} 那句说明是空的`).not.toBe('');
      expect(note, `${name} 的说明还在指不存在的站点级按钮`).not.toContain('跟着上面那一次一起处理');
      for (const word of banned) {
        expect(note, `${name} 的说明里还有实现词「${word}」`).not.toContain(word);
      }
    }
    expect(readSource(EXECUTORS_SOURCE)).not.toContain('跟着上面那一次一起处理');
  });
});
