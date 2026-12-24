/**
 * @file siteSyncDiscipline.test.ts
 * @description 数据同步页的三条硬口径：时刻只在同步结束那一刻写、界面不排定时器、界面不下登录态有效性的结论
 * @module apps/dashboard/pages/dataSync
 *
 * 做法与 shared/dataAssets/assetRegistry.test.ts 一样：直接读源文件文本判定。
 * 这三条都是"做错了界面看起来照样对"的口径，只靠行为用例抓不住，所以钉在源码上。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

const VIEW_SOURCE = 'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts';

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 渲染层与取数层：这些文件里出现"记时刻"就说明写在了界面上，而不是同步结束处。 */
const UI_LAYERS = [
  'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts',
  'apps/extension/src/apps/dashboard/pages/dataSync/syncSettingsPanel.ts',
  'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel.ts',
  'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncSources.ts',
  'apps/extension/src/apps/dashboard/pages/dataSync/siteSessionFetch.ts',
  'apps/extension/src/dashboard/partials/tabs/sync.html',
];

describe('数据同步页 · 同步时刻只在同步结束时写', () => {
  it.each(UI_LAYERS)('%s 不写同步时刻', (file) => {
    expect(readSource(file)).not.toContain('recordSiteSyncCompleted');
  });

  it('写入点挂在既有同步流程的结束回调上', () => {
    // JavDB 拉取：三条完成回调都汇到这一个出口
    const ui = readSource('apps/extension/src/dashboard/dataSync/ui.ts');
    expect(ui).toContain('recordSiteSyncCompleted');
    const showSuccess = ui.slice(ui.indexOf('public showSuccess'));
    expect(showSuccess).toContain('recordSiteSyncCompleted(JAVDB_ACTOR_SOURCE)');

    // StripChat 关注采集：跑完一轮才算这一站同步过一次
    const tab = readSource('apps/extension/src/dashboard/tabs/sync.ts');
    expect(tab).toContain('recordSiteSyncCompleted(STRIPCHAT_SITE_ID)');
  });
});

describe('数据同步页 · 界面不排定时器', () => {
  it.each(UI_LAYERS)('%s 里没有定时器与闹钟', (file) => {
    const source = readSource(file);
    expect(source).not.toMatch(/setInterval\s*\(/);
    expect(source).not.toMatch(/setTimeout\s*\(/);
    expect(source).not.toContain('chrome.alarms');
  });

  // 同步跑完后的当场刷新走的是页面内事件（data-sync-completed / data-sync-error），
  // 接线页同样不许改成轮询：这里只扫这一页的接线文件，既有拉取流程文件不在射程内。
  it('页面接线文件里也没有靠定时器轮询刷新的余地', () => {
    const source = readSource('apps/extension/src/dashboard/tabs/sync.ts');
    expect(source).not.toMatch(/setInterval\s*\(/);
    expect(source).not.toMatch(/setTimeout\s*\(/);
    expect(source).not.toContain('chrome.alarms');
  });
});

describe('数据同步页 · 界面只说事实', () => {
  it.each([
    'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts',
    'apps/extension/src/apps/dashboard/pages/dataSync/syncSettingsPanel.ts',
    'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel.ts',
    'apps/extension/src/dashboard/partials/tabs/sync.html',
    'apps/extension/src/apps/dashboard/pages/dataSync/siteSessionFetch.ts',
  ])('%s 里没有登录态有效性的断言词', (file) => {
    const source = readSource(file);
    for (const banned of ['凭据有效', '需要重新登录', '登录已失效', '凭据过期']) {
      expect(source).not.toContain(banned);
    }
  });

  it('界面文案里没有写死的站点数量', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view).toContain('${this.cards.length} 个');
    expect(view).not.toMatch(/\d+ 个站点/);
  });
});

/**
 * 12-21：数据同步页改成左侧站点栏 + 右侧站点同步区，右侧默认显示第一站。
 * 下面这几条钉住新形状，防止又退回"卡片行 + 下方折叠容器"或"整页切换"。
 */
describe('数据同步页 · 左侧站点栏与右侧同步区', () => {
  it('不是整页切换，也不是卡片行下方的折叠容器：右侧同步区一直在', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view, '整页切换用的那个视图块已经删了，不许写回来').not.toContain('sync-site-detail');
    expect(view, '不许再把总览整块藏起来').not.toMatch(/overview\.hidden\s*=/);
    expect(view, '折叠容器的写法已经删除，不许写回来').not.toContain('sync-site-container-shell');
    expect(view, '右侧同步区按常量写 id').toContain('id="${SITE_SYNC_CONTAINER_ID}"');
    expect(view, '页面布局用左右两列').toContain('sync-layout');
  });

  it('左侧每一项是原生按钮，选中走 select-site 而不是展开/收起', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view).toContain('data-sync-action="select-site"');
    expect(view).toContain('role="tab"');
    expect(view).toContain('aria-selected=');
    expect(view, '旧的整卡展开动作已经删除').not.toContain('data-sync-action="open-site"');
    expect(view, '不再有收起/关闭站点的手势').not.toContain('closeSite()');
  });

  it('默认选第一站：选中状态只由这一个字段记，没选过或选中的站不在了就回落到第一站', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view, '选中的站只由这一个字段记').toContain('private selectedSiteId: string | null = null');
    expect(view).toContain('this.selectedSiteId = this.cards[0]?.siteId ?? null');
    expect(view).toContain('selectSite(siteId: string)');
  });

  it('页头那句说清"左边选站点，右边看这一站能做什么"', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view).toContain('左边选站点，右边看这一站能做什么');
    expect(view, '旧那句已经与这一版无关').not.toContain('新增站点适配器后会自动出现在下方');
  });
});

describe('数据同步页 · 获取登录态只复用现成通道与现成事件', () => {
  const FETCH_LAYER = 'apps/extension/src/apps/dashboard/pages/dataSync/siteSessionFetch.ts';
  const WIRING = 'apps/extension/src/dashboard/tabs/sync.ts';

  it('上传走既有 pushSiteSessionVault，页面这层不自己拼请求', () => {
    // 按钮层只调 fetchSiteSessionOnDemand，后者调 pushSiteSessionVault；这里没有第二个上传出口
    const fetch = readSource(FETCH_LAYER);
    expect(fetch).toContain('fetchSiteSessionOnDemand');
    expect(fetch).not.toMatch(/fetch\s*\(/);
    expect(fetch).not.toContain('putVault');
    const vault = readSource('apps/extension/src/features/cloudSync/siteSessionVault.ts');
    expect(vault).toMatch(/export async function pushSiteSessionVault/);
    expect(vault).toContain('pushSiteSessionVault(siteId, \'manual-fetch\', options)');
  });

  it('当场刷新只用已有的两个事件名，不新增事件、不查表造新名', () => {
    const bus = readSource('apps/extension/src/dashboard/services/eventBus.ts');
    expect(bus).toContain("'data-sync-completed'");
    expect(bus).toContain("'data-sync-error'");
    // 按钮层自己不喊新事件名：事件名只出现在接线页那两行既有 emit 上
    const fetch = readSource(FETCH_LAYER);
    expect(fetch).not.toMatch(/emit\(\s*['"`]/);
    const wiring = readSource(WIRING);
    expect(wiring).toContain("emit('data-sync-completed', { result: payload })");
    expect(wiring).toContain("emit('data-sync-error', payload)");
  });

  it('采集与上传只由点击发起：接线页把两个按钮接到按钮层', () => {
    const wiring = readSource(WIRING);
    expect(wiring).toContain('fetchSession: (siteId) => fetchOneSiteSession(siteId, sessionFetchEvents)');
    expect(wiring, '逐站批量取登录态已取消，页面只允许按当前站点取一次').not.toContain('fetchAllSessions');
    expect(wiring).not.toContain('fetchEverySiteSession');
  });
});
