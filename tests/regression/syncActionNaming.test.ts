/**
 * @file syncActionNaming.test.ts
 * @description 数据同步页两个同步动作的命名区分锁：顶部那枚走云端核对，站点那枚走账号拉取，名字不许再撞
 * @module tests/regression
 *
 * 立约原因（12-08）：这一页有两枚"同步"，做的是两件不同的事——
 *  - 顶部 `syncAll` → `features/cloudSync` 的 `runCloudSyncExclusive()`：把本机的与云端的互相比一遍，
 *    记一条 `kind:'cloud'` 的同步记录；
 *  - 站点卡上 `syncSite` → `SITE_ACTION_HANDLERS`：JavDB 派发 `{type:'all'}`（已观看 + 想看），
 *    StripChat 跑关注那一轮，记的是 `kind:'records'` / `kind:'site'`。
 * 以前一个叫「全部立即同步」、一个叫「立即同步」，都带「立即同步」四个字，
 * 而站点级那条派发内部又叫 `'all'`（同步记录里写成「同步全部」）——同一个"全部"指着两件事。
 *
 * 本文件锁五件事：
 * 1. 两个动作各有自己的按钮文案，且互不为子串（拦：任一枚退回「立即同步」这个共用说法）；
 * 2. 顶部那枚点明"与云端"；站点那枚的名字**按站点给**（StripChat 是关注的主播、JavDB 是已观看+想看），
 *    并且视图侧两处都必须取自 `sitePullActionLabel`（拦：改回一句通用话，或某一处写死）；
 * 3. 按钮文案不含 `user-status-reports.md` 第 5 节禁用的实现词（拦：把内部说法写给用户看）；
 * 4. 站点容器里「跟着上面那一次一起处理」那句指得到同一块容器里的一枚真按钮（拦：只留一句指空处的人话）；
 * 5. 云端那一趟记进同步记录的名字不叫「同步全部」（拦：记录与按钮各叫一个"全部"）。
 *
 * 判定是源码文本级的：拦得住改文案改回撞名、往文案里塞实现术语、把单站那个入口删掉这三类真实翻车；
 * 拦不住把两个动作的功能本身对调（那属行为面，由 `tests/dom/siteSyncPage.test.ts` 的点击用例管）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SyncManagerFactory } from '../../apps/extension/src/dashboard/dataSync/syncers';

const root = process.cwd();
const VIEW_SOURCE = 'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts';
const TAB_SOURCE = 'apps/extension/src/dashboard/tabs/sync.ts';
/** `user-status-reports.md` 第 5 节列出的实现术语（只挑会漏进界面文案的那些）。 */
const BANNED_WORDS = [
  '墓碑', '软删除', '幂等', 'LWW', '后写者胜', '落库', '出件', '收口', '闭环',
  '拉齐', '对齐口径', 'dry-run', '游标', '实体',
];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 从渲染源码里按 data-sync-action 抠出按钮文案（同名按钮多处出现时取第一枚，并要求各处一致）。 */
function buttonLabels(action: string): string[] {
  const source = readSource(VIEW_SOURCE);
  const pattern = new RegExp(`data-sync-action="${action}"[^>]*>([^<]+)<`, 'g');
  const labels = Array.from(source.matchAll(pattern), match => match[1].trim());
  expect(labels.length, `界面里找不到 data-sync-action="${action}" 的按钮`).toBeGreaterThan(0);
  return labels;
}

describe('数据同步页 · 两个同步动作的名字必须分得开', () => {
  const cloudLabel = buttonLabels('sync-all')[0] ?? '';
  const siteLabels = buttonLabels('sync-site');
  const siteLabel = siteLabels[0] ?? '';

  it('顶部（云端核对）与站点（账号拉取）是两个说法，不再共用「立即同步」', () => {
    expect(cloudLabel).not.toBe(siteLabel);
    expect(cloudLabel).not.toContain('立即同步');
    expect(siteLabel).not.toContain('立即同步');
    // 互不为子串：摆在一起时不能一个名字把另一个包进去
    expect(cloudLabel.includes(siteLabel)).toBe(false);
    expect(siteLabel.includes(cloudLabel)).toBe(false);
  });

  it('站点同步区那一枚的名字从 sitePullActionLabel 取，不写死一站的说法', () => {
    // 12-21：右侧只剩一块站点同步区（左侧只是站点列表），名字仍按站点来自 sitePullActionLabel
    const view = readSource(VIEW_SOURCE);
    const hits = view.match(/sitePullActionLabel\(/g) ?? [];
    expect(hits.length, '站点同步区要取 sitePullActionLabel').toBeGreaterThanOrEqual(1);
    for (const label of siteLabels) expect(label).toContain('sitePullActionLabel');
  });

  it('顶部那句点明是跟云端比，站点那几个名字各自说清会带回什么', () => {
    expect(cloudLabel, '顶部那枚做的是云端互相比对，文案要带上云端').toContain('云端');
    // 站点那枚的名字在接线侧按站点给：StripChat / JavDB 各一句，且都不是那句通用的"拉回这一站的记录"
    const tab = readSource(TAB_SOURCE);
    expect(tab).toContain("'同步关注的主播'");
    expect(tab).toContain("'同步已观看与想看'");
    expect(tab).not.toContain("'拉回这一站的记录'");
    expect(tab).toContain('sitePullActionLabel');
  });

  it('三枚按钮的文案都不含实现术语', () => {
    const targets: Array<[string, string]> = [
      ['sync-all', cloudLabel],
      ['sync-site', siteLabel],
      ['fetch-all', buttonLabels('fetch-all')[0] ?? ''],
      ['fetch-session', buttonLabels('fetch-session')[0] ?? ''],
    ];
    for (const [action, label] of targets) {
      for (const word of BANNED_WORDS) {
        expect(label, `${action} 的按钮文案里有实现词「${word}」`).not.toContain(word);
      }
    }
  });

  it('容器里「跟着上面那一次」那句指得到同一块容器里的那一枚真按钮', () => {
    const view = readSource(VIEW_SOURCE);
    // 不画按钮的那些行，指向的是容器底部那一枚站点级按钮；它必须在同一块容器里画出来。
    expect(view, '容器底部没有画动作条，行里那句"跟着上面那一次"就指空了')
      .toContain('sync-site-container-actions');
    expect(view, '容器底部那一枚的名字必须由注入的 sitePullActionLabel 给，不许在渲染层写死一站的说法')
      .toContain('this.deps.actions.sitePullActionLabel(siteId)');
    expect(view, '站点级那句说明必须由注入的 sitePullHint 给，不许在渲染层写死一站的说法')
      .toContain('this.deps.actions.sitePullHint(siteId)');
  });

  it('云端那一趟在同步记录里的名字不再叫「全部」', () => {
    const tab = readSource(TAB_SOURCE);
    expect(tab, '记进同步记录的云端那一笔要有自己明确的名字').toContain("label: '云端同步'");
    expect(tab).not.toMatch(/label:\s*'同步全部'/);
  });

  it('账号拉取那一趟记进同步记录的名字不再是一个光秃秃的「全部」', () => {
    // 真浏览器 12-08 实测：同步记录里出现过一行 label 就是「全部」，
    // 与云端那一笔挨着，用户读不出哪条是拉账号、哪条是跟云端比。
    // 12-08 第二笔：名字的出处收进 `syncConfig.ts` 的 SYNC_OPTIONS，这里不再抠 switch 源码，
    // 直接问工厂要那一行会显示的名字——它和同步记录读的是同一个函数。
    const allLabel = SyncManagerFactory.getSyncTypeDisplayName('all');
    expect(allLabel, "账号拉取那一笔的名字要说出它拉的是什么，不能只写「全部」").not.toBe('全部');
    expect(allLabel).toContain('已观看');
    expect(allLabel).toContain('想看');
  });
});
