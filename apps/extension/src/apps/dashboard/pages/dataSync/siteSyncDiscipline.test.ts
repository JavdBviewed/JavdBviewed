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
    const view = readSource('apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts');
    expect(view).toContain('站点（${this.cards.length}）');
    expect(view).not.toMatch(/站点（\d/);
  });
});

/**
 * 12-13：这一页从"整页切到单站视图"改成"整卡入口 + 卡片行下方通用容器"。
 * 下面这几条钉的是新形状本身——它最容易被改回去的地方不是某句文案，而是又冒出一个整页切换。
 */
describe('数据同步页 · 整卡入口与卡片下方的容器', () => {
  it('不再整页切换到单站视图：总览一直是那一块', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view, '整页切换用的那个视图块已经删了，不许写回来').not.toContain('sync-site-detail');
    expect(view, '不许再把总览整块藏起来（那就是整页切换）').not.toMatch(/overview\.hidden\s*=/);
    // 容器插在卡片网格之后：位置就在卡片行下方
    const gridIndex = view.indexOf('sync-site-grid');
    const shellIndex = view.indexOf('sync-site-container-shell');
    expect(gridIndex).toBeGreaterThan(-1);
    expect(shellIndex, '容器没有画在卡片网格之后').toBeGreaterThan(gridIndex);
  });

  it('整张卡可点：带 open-site 动作、role=button、tabindex=0，并接住 Enter 与空格', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view).toContain('data-sync-action="open-site"');
    expect(view).toContain('role="button"');
    expect(view).toContain('tabindex="0"');
    expect(view, '键盘 Enter/空格要能打开容器').toMatch(/event\.key !== 'Enter'[\s\S]{0,80}' '/);
  });

  it('同一时间只开一个：开与收都只改这一处状态，收起时把全局监听解掉', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view, '开哪一站只由这一个字段记').toContain('private openSiteId: string | null = null');
    expect(view).toContain('openSite(siteId: string)');
    expect(view).toContain('closeSite()');
    expect(view, 'Esc 要能收起').toContain("event.key === 'Escape'");
    expect(view, '点外部要能收起，且收起后解绑，不在页面上攒监听').toContain('unbindDismissers');
  });

  it('页头那句说清"点卡片"这件事', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view).toContain('点卡片看这一站能同步什么');
    expect(view, '旧那句"新增站点适配器后会自动出现在下方"已经与这一版无关')
      .not.toContain('新增站点适配器后会自动出现在下方');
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
    expect(wiring).toContain('fetchAllSessions: () => fetchEverySiteSession(this.cardSiteIds(), sessionFetchEvents)');
    // 站点清单跟着这一页画出来的卡走，不在接线里写死站点名
    expect(wiring).toContain('this.lastSources?.model.sites ?? []');
  });
});
