/**
 * @file syncRowButtonHonesty.test.ts
 * @description 数据同步页单站视图的行级按钮诚实锁：行名与实际派发的同步类型同源，对不上执行者的行不许有按钮
 * @module tests/regression
 *
 * 立约原因（12-08）：`buildSiteContentRows` 给每一行都标了「可点」，`siteSyncView` 就每行画一枚「同步」，
 * 而 `dashboard/tabs/sync.ts` 的 `syncContent` 写成
 * `syncContent: async (siteId, rowName) => \`${rowName}：${await syncSite(siteId)}\``
 * ——行名只进文案，动作一律走站点级（JavDB 那一站派发的是 `{type:'all'}`，
 * 见 `sync.ts` 的 `SITE_ACTION_HANDLERS.javdb`，而 `syncers/allSync.ts:86`/`:132` 说明
 * `'all'` 跑的是「已观看 + 想看」）。结果：**点「演员库」实际拉的是已观看+想看，一个字都不碰演员库。**
 * 这不是文案瑕疵，是界面承诺了机器没做的事。
 *
 * 修法是一个出处：`syncRowExecutors.ts` 那张表同时决定
 *  ① 这一行画不画按钮（`siteSyncModel.buildSiteContentRows` 读它）
 *  ② 点了派发哪个同步类型（`dashboard/tabs/sync.ts` 的 `syncContent` 读它）
 * 所以「行名说做 A、机器做 B」在这条链上写不出来。
 *
 * 12-13 起行列表从"整页切到单站视图"搬进了卡片行下方的通用容器，本锁的口径不变：
 * 行名与执行者同源、对不上执行者的行不画按钮（连灰的都不画）。
 *
 * 本文件锁六件事，逐条写清拦得住什么：
 * 1. 执行者表的键与界面画的行名逐字同源（拦：改了行名忘了改表 → 该行静默失去按钮）；
 * 2. 表里登记的 syncType 必须是 `SYNC_OPTIONS` 里真存在、且 `SyncManagerFactory` 造得出管理器的类型
 *    （拦：往表里塞一个只有名字没有实现的类型，让按钮回到"点了没反应"）；
 * 3. 每一个登记的 syncType 在界面上必须有对应的执行者语义（actors 写演员库、all 写影片记录）——
 *    按 `syncers/` 的源文件存在性与工厂分支核，不凭注释（拦：删掉 actorSync 可执行链而表还留着）；
 * 4. `syncContent` 不许再出现"行名进文案、动作走站点级"的写法，且必须调用 `resolveSyncRowExecutor`
 *    （拦：把派发改回统一 `syncSite(siteId)`——这正是 12-08 的原始缺陷，变异验证 M1）；
 * 5. 站点级派发（`SITE_ACTION_HANDLERS`）与行级派发共用同一个 `sync-requested` 出口，
 *    不许出现第二套消息名（拦：为行级另开一条通道，两条链各跑各的）；
 * 6. 对不上执行者的行既不画按钮也不画灰按钮，改写那句人话；且 `siteSyncModel` 只许通过
 *    `canSyncRow` 判可点（拦：在模型里另写一份 actionable 常量，与表脱钩）。
 *
 * 判定是源码文本级 + 现成表引用的，因此：
 * - 拦得住「派发退回统一 all」「行名与表键脱钩」「表里登记一个不存在的执行者」
 *   「灰按钮写回来」「模型里硬编码 actionable」「另开第二条派发通道」这六类真实翻车写法；
 * - 拦不住把某一行整个删掉（那是内容取舍，不属本锁），也拦不住把 `syncType` 换成
 *   仍然存在的另一个真实类型（那需要同时改表与界面文案，属 review 面）。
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

describe('数据同步页 · 行名与执行者表同源', () => {
  it('界面画出的每一行名，执行者表里都有登记（不漏行）', () => {
    const names = buildSiteContentRows(
      entry('javdb', ['video', 'newWork', 'enhancedData']),
      model() as never,
    ).map(row => row.name);
    expect(names).toEqual(['演员库', '番号库', '新作品队列', '增强信息']);
    for (const name of names) {
      expect(Object.prototype.hasOwnProperty.call(SYNC_ROW_EXECUTORS, name), `${name} 没有在执行者表里登记`)
        .toBe(true);
    }
  });

  it('执行者表与不画按钮说明表的键，都在界面真会画出来的行名里（不养野键）', () => {
    const drawn = new Set(buildSiteContentRows(
      entry('javdb', ['video', 'newWork', 'enhancedData']),
      model() as never,
    ).map(row => row.name));
    for (const key of Object.keys(SYNC_ROW_EXECUTORS)) {
      expect(drawn.has(key), `执行者表里的键 "${key}" 不是界面会画的行名（行名被改名而表没跟上）`)
        .toBe(true);
    }
    for (const key of Object.keys(SYNC_ROW_NO_BUTTON_NOTE)) {
      expect(drawn.has(key), `不画按钮说明里的键 "${key}" 不是界面会画的行名`).toBe(true);
    }
  });
});

describe('数据同步页 · 登记出来的执行者必须真能跑', () => {
  it('每个登记的 syncType 都是现成同步选项里的类型', () => {
    const known = new Set(SYNC_OPTIONS.map(option => option.type));
    for (const executor of Object.values(SYNC_ROW_EXECUTORS)) {
      if (!executor) continue;
      expect(known.has(executor.syncType), `${executor.id} 登记的 ${executor.syncType} 不在现成同步类型里`)
        .toBe(true);
    }
  });

  it('每个登记的 syncType 都有真的执行者文件与工厂分支', () => {
    const factory = readSource('apps/extension/src/dashboard/dataSync/syncers/index.ts');
    const seen = new Set<string>();
    for (const executor of Object.values(SYNC_ROW_EXECUTORS)) {
      if (!executor) continue;
      seen.add(executor.syncType);
      expect(factory, `SyncManagerFactory 没有 ${executor.syncType} 这一支`).toContain(`case '${executor.syncType}'`);
    }
    // 演员库这一行靠的是 actorSync 这条链，不是 allSync：链断在这儿，行名立刻变成第二套谎话
    expect(fs.existsSync(path.resolve(root, 'apps/extension/src/dashboard/dataSync/syncers/actorSync.ts'))).toBe(true);
    expect(seen.has('actors'), '演员库必须仍能派发到 actors 这条现成流程').toBe(true);
  });

  it('actors 这条流程写的确实是演员库那张表（行名与写入对象对得上）', () => {
    const service = readSource('apps/extension/src/features/actors/actorSync.ts');
    expect(service, "actorSync 不再把记录写成 javdb 来源，行尾计数就对不上它拉的东西")
      .toContain("source: 'javdb'");
  });
});

describe('数据同步页 · 派发只能按行走', () => {
  it('syncContent 读执行者表派发，不再一律走站点级', () => {
    const tab = readSource(TAB_SOURCE);
    expect(tab, 'tabs/sync.ts 不再引用执行者表：行名又只剩装饰作用').toContain('resolveSyncRowExecutor');
    expect(tab).toContain('dispatchSyncType(executor.syncType)');
    // 12-08 的原始缺陷写法，一个字都不许回来
    expect(tab, '行名进文案、动作走站点级 = 点演员库拉已观看+想看，这条不许复活')
      .not.toMatch(/syncContent:\s*async\s*\(siteId,\s*rowName\)\s*=>\s*`\$\{rowName\}：\$\{await syncSite\(siteId\)\}`/);
  });

  it('演员库派发 actors，番号库/新作品队列/增强信息没有行级按钮', () => {
    expect(resolveSyncRowExecutor('javdb', '演员库')?.syncType).toBe('actors');
    expect(canSyncRow('javdb', '演员库')).toBe(true);
    for (const name of ['番号库', '新作品队列', '增强信息']) {
      expect(canSyncRow('javdb', name), `${name} 没有按这一站单独做的现成流程，不该有按钮`).toBe(false);
    }
    // 别的站点没有按站单独拉演员的流程
    expect(canSyncRow('javbus', '演员库')).toBe(false);
    expect(canSyncRow('stripchat', '演员库')).toBe(false);
  });

  it('行级与站点级共用同一个 sync-requested 出口，不另开消息名', () => {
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

  it('容器底部也不画灰按钮：没有单独拉取能力时只留一句淡字说明', () => {
    const view = readSource(VIEW_SOURCE);
    // 动作条里那一枚主按钮必须挂在 canSync 上；另一支只能是淡字说明，不画灰按钮
    const actions = view.slice(view.indexOf('sync-site-container-actions'));
    expect(actions, '容器底部的主按钮没有按 canSync 决定画不画').toMatch(/canSync\s*\?/);
    expect(actions, '容器底部缺了主按钮那一支（有能力的站要画得出这一枚）').toContain('data-sync-action="sync-site"');
    expect(actions, '容器底部缺少那句"为什么没有"的淡字').toContain('sync-site-container-note');
    // 「获取登录态」是同一块动作条里唯一不按站点能力判定的按钮，不许给它加 disabled
    const fetchButton = view.match(/<button[^>]*data-sync-action="fetch-session"[\s\S]*?<\/button>/g) ?? [];
    expect(fetchButton.length, '找不到「获取登录态」那几枚按钮').toBeGreaterThan(0);
    for (const button of fetchButton) {
      expect(button, '「获取登录态」置灰了：登记没登记都要点一下才听得到回话').not.toContain('disabled');
    }
  });

  it('每一句"在哪儿做"都非空且不含实现词', () => {
    const banned = ['墓碑', '软删除', '幂等', 'LWW', '落库', '出件', '收口', '闭环', '拉齐', '对齐口径', 'dry-run', 'entity'];
    for (const [name, note] of Object.entries(SYNC_ROW_NO_BUTTON_NOTE)) {
      expect(note.trim(), `${name} 那句说明是空的`).not.toBe('');
      for (const word of banned) {
        expect(note, `${name} 的说明里还有实现词「${word}」`).not.toContain(word);
      }
    }
  });
});
