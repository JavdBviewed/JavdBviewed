/**
 * @file listsPageSyncEntry.test.ts
 * @description 同源锁：收藏中心那五枚按钮的「画不画 / 派发什么 / 空着时怎么说」只许有一个出处
 * @module tests/regression
 *
 * 立约原因（12-08 第一件）：
 * 公开发布线 v2.1 上，同步页九项俱全（`partials/tabs/sync.html` 的 `sync-options-grid` + 五枚静态按钮，
 * `dataSync/ui.ts` 的 `renderSyncOptions()` 渲染 9 项、逐枚绑 `handleSyncClick(type)`），用户点得到。
 * 12-01 改版 `a70588390` 把选项格删掉之后，v3.0 里 `sync-options-grid` 与 `data-sync-type` 在界面与脚本
 * 上的命中数为 0，唯一的派发点只剩 `dashboard/tabs/sync.ts` 的 `'all'` 与 `'actors'`。
 * 而清单页那五句空态照旧写着「请先到"数据同步"里执行"同步清单/系列/番号/片商/導演"」——
 * 那一页没有那枚按钮；`lists.html` 的「去同步」也只把 hash 指到 #tab-sync，把人送进一间空屋。
 * 与此同时 `syncers/{lists,series,labels,makers,directors}Sync.ts` 五条流程一直活着、
 * `SyncManagerFactory.getSyncManager` 五个 case 全在，只差一个能点的地方。
 *
 * 本锁保住四件事（都是"改名/改版之后界面会重新开始骗人"的形状）：
 * 1. 模板里每一枚 `data-lists-sync-panel` 在表里都有登记，表里每一条在模板里都有按钮——不养孤儿；
 * 2. 按钮文案与表里的 `label` 逐字一致（改了表忘改模板 = 名字与行为分家，正是 12-08 那一族）；
 * 3. 派发只走现成的 `sync-requested{type}`，`syncType` 必须是 `syncConfig` 里已有的类型、
 *    且 `SyncManagerFactory` 真有对应分支——不许新增消息类型，也不许登记一条跑不起来的路；
 * 4. 空态文案必须由 `listsPageEmptyTip` 出，五句都不许再指向一个不存在的按钮。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LISTS_PAGE_SYNC_EXECUTORS,
  listsPageEmptyTip,
  listsPageSyncExecutorFor,
} from '../../apps/extension/src/apps/dashboard/pages/dataSync/syncRowExecutors';
import { SYNC_OPTIONS } from '../../apps/extension/src/dashboard/config/syncConfig';

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.resolve(root, rel), 'utf8');

const TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/lists.html';
const LISTS_TAB = 'apps/extension/src/dashboard/tabs/lists.ts';
const SYNCERS_INDEX = 'apps/extension/src/dashboard/dataSync/syncers/index.ts';

const template = read(TEMPLATE);
const listsTab = read(LISTS_TAB);

describe('收藏中心同步入口 · 模板与执行者表同源', () => {
  it('模板里每一枚按钮在表里都有登记，表里每一条在模板里都有按钮', () => {
    const drawn = Array.from(template.matchAll(/data-lists-sync-panel="([^"]+)"/g), m => m[1]);
    expect(drawn.length, '模板里的按钮数变了').toBe(LISTS_PAGE_SYNC_EXECUTORS.length);
    for (const panel of drawn) {
      expect(listsPageSyncExecutorFor(panel), `模板画了 "${panel}" 这一枚，表里却没登记`).not.toBeNull();
    }
    for (const executor of LISTS_PAGE_SYNC_EXECUTORS) {
      expect(drawn, `表里登记了 "${executor.panel}"，模板却没有那枚按钮`).toContain(executor.panel);
    }
    // 同一个面板不许画两枚（四个子面板互斥显示，多一枚只会多一个说不清的动作）
    expect(new Set(drawn).size, '同一个面板画了多枚按钮').toBe(drawn.length);
  });

  it('按钮文案与表里的 label 逐字一致（改了表忘改模板就是名字与行为分家）', () => {
    for (const executor of LISTS_PAGE_SYNC_EXECUTORS) {
      // 按钮里可能带 <i> 图标，取整段文本再剥标签
      const hit = template.match(
        new RegExp(`<(button|a)[^>]*data-lists-sync-panel="${executor.panel}"[^>]*>([\\s\\S]*?)</\\1>`),
      );
      expect(hit, `${executor.panel} 找不到按钮`).not.toBeNull();
      const text = hit![2].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
      expect(text, `${executor.panel} 的按钮文案与表里不一致`).toBe(executor.label);
    }
  });

  it('派发的是现成同步类型，且工厂里真有对应分支', () => {
    // 类型词表直接问 syncConfig 要（12-08 起那是唯一一份）；以前靠缩进正则抠源码，
    // 表里加一行换个排版就会把这条锁悄悄变成空集合。
    const known = new Set<string>(SYNC_OPTIONS.map(option => option.type));
    expect(known.size, '现成同步类型词表解析成了空集合，这条锁已经不设防').toBeGreaterThan(0);
    const factory = read(SYNCERS_INDEX);
    const seen = new Set<string>();
    for (const executor of LISTS_PAGE_SYNC_EXECUTORS) {
      expect(known, `${executor.syncType} 不在现成同步类型里（不许新增类型）`).toContain(executor.syncType);
      expect(factory, `SyncManagerFactory 没有 ${executor.syncType} 这一支`).toContain(`case '${executor.syncType}'`);
      seen.add(executor.syncType);
    }
    // 五屏五条，一份不重复：一份登记一条，各派各的
    expect(seen.size).toBe(LISTS_PAGE_SYNC_EXECUTORS.length);
  });

  it('五条执行者文件都还在（表能派发的东西不许已经被人删了）', () => {
    const files: Record<string, string> = {
      lists: 'apps/extension/src/dashboard/dataSync/syncers/listsSync.ts',
      series: 'apps/extension/src/dashboard/dataSync/syncers/seriesSync.ts',
      labels: 'apps/extension/src/dashboard/dataSync/syncers/labelsSync.ts',
      makers: 'apps/extension/src/dashboard/dataSync/syncers/makersSync.ts',
      directors: 'apps/extension/src/dashboard/dataSync/syncers/directorsSync.ts',
    };
    for (const executor of LISTS_PAGE_SYNC_EXECUTORS) {
      const rel = files[executor.syncType];
      expect(rel, `${executor.syncType} 没有对应的执行者文件`);
      expect(fs.existsSync(path.resolve(root, rel)), `${rel} 被删了，这一枚按钮就是第二处谎`).toBe(true);
    }
  });
});

describe('收藏中心同步入口 · 派发只有一个出口', () => {
  it('清单页只走 sync-requested 这条现成通道，不新增消息类型', () => {
    expect(listsTab, '清单页不再用现成的 sync-requested 通道了').toContain(
      `new CustomEvent('sync-requested', { detail: { type: executor.syncType } })`,
    );
    // 派发内容必须查表得到，不许在本页再抄一份 panel→type 的映射
    expect(listsTab).toContain('listsPageSyncExecutorFor(panel)');
    expect(listsTab).toContain("from '../../apps/dashboard/pages/dataSync/syncRowExecutors'");
    expect(listsTab.match(/detail:\s*\{\s*type:\s*'[a-z-]+'/g) || [],
      '清单页写死了派发的类型：又是一处第二手').toHaveLength(0);
  });

  it('派发前必须先把接收端接上（否则用户点了没动静）', () => {
    // sync-requested 的监听器与进度节点都长在数据同步页的初始化里，
    // 用户没进过那一页时派发出去没人接（12-08 真浏览器实测：停在 #tab-lists 派发，页面零反应）。
    const body = listsTab.slice(
      listsTab.indexOf('private async dispatchCollectionSync('),
      listsTab.indexOf('private async ensureSyncReceiverReady('),
    );
    expect(body, '找不到派发那一段').not.toBe('');
    expect(body).toContain('await this.ensureSyncReceiverReady()');
    const readyAt = body.indexOf('await this.ensureSyncReceiverReady()');
    const dispatchAt = body.indexOf("document.dispatchEvent(new CustomEvent('sync-requested'");
    expect(dispatchAt, '派发那一句不在本段里').toBeGreaterThan(-1);
    expect(dispatchAt, '在接上接收端之前就派发了').toBeGreaterThan(readyAt);
    // 接收端自己必须用现成的两个幂等入口，且先挂节点再 init（SyncUI 的绑定时机只有一次）
    const receiver = listsTab.slice(
      listsTab.indexOf('private async ensureSyncReceiverReady('),
      listsTab.indexOf('private bindEvents(): void {', listsTab.indexOf('private async ensureSyncReceiverReady(')),
    );
    const mountAt = receiver.indexOf("await mountTabIfNeeded('tab-sync')");
    const initAt = receiver.indexOf('await dataSync.initDataSyncSection()');
    expect(mountAt, '没先挂数据同步页的节点').toBeGreaterThan(-1);
    expect(initAt, '没先接上 sync-requested 的监听器').toBeGreaterThan(mountAt);
    expect(receiver).not.toContain("new CustomEvent('sync-requested'");
  });

  it('那句提示必须告诉用户去哪儿看进度，不许含糊其辞', () => {
    const showMessageLines = listsTab.split('\n').filter(l =>
      l.includes('showMessage(') && (l.includes('交给数据同步') || l.includes('进度')),
    );
    expect(showMessageLines.length, '派发后没有给出"进度在哪儿"这句话').toBeGreaterThan(0);
    expect(showMessageLines.join('\n')).toContain('进度与取消都在那一页');
  });
});

describe('收藏中心空态文案 · 不许再指向不存在的按钮', () => {
  it('五句空态都由同源函数出，模板与脚本里都不留第二份写法', () => {
    for (const panel of ['lists', 'series', 'labels', 'makers', 'directors']) {
      expect(listsPageEmptyTip(panel), `${panel} 的空态没提本屏那枚按钮`).toContain(
        listsPageSyncExecutorFor(panel)!.label,
      );
    }
    expect(listsTab.match(/请先到"数据同步"里执行/g) || [],
      '又有文案指向数据同步页里那枚不存在的按钮').toHaveLength(0);
    // 主语要各屏各的：清单那一屏不能写成"收藏清单"，四份索引也不能只说"番号"
    expect(listsPageEmptyTip('lists')).toContain('暂无清单数据');
    expect(listsPageEmptyTip('lists')).not.toContain('暂无收藏清单');
    expect(listsPageEmptyTip('series')).toContain('暂无收藏系列');
    expect(listsPageEmptyTip('labels')).toContain('暂无收藏番号');
    expect(listsPageEmptyTip('makers')).toContain('暂无收藏片商');
    expect(listsPageEmptyTip('directors')).toContain('暂无收藏導演');
  });

  it('空态文案里出现的按钮名，必须是本屏真画出来的那枚', () => {
    const templatePanels = Array.from(template.matchAll(/data-lists-sync-panel="([^"]+)"/g), m => m[1]);
    for (const panel of templatePanels) {
      const executor = listsPageSyncExecutorFor(panel)!;
      // 本屏文案指本屏按钮：跨屏指认会让用户在一屏里找另一枚按钮
      expect(listsPageEmptyTip(panel)).toContain(executor.label);
      for (const other of LISTS_PAGE_SYNC_EXECUTORS) {
        if (other.panel === panel) continue;
        expect(listsPageEmptyTip(panel), `${panel} 的空态指向了别屏的按钮`).not.toContain(other.label);
      }
    }
  });
});
