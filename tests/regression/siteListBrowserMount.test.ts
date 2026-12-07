/**
 * @file siteListBrowserMount.test.ts
 * @description 「按站点看清单」在收藏中心的挂载锁：模板里有那块节点、查找键与模板同源、进这一类确实挂载、缺节点留告警
 * @module tests/regression
 *
 * 立约原因（12-06）：这一段（选一份本地清单 → 看这一站装了哪些片 → 逐条撤出）原先只在
 * 「来源资料」页，而那页的入口已按用户要求撤下；收藏中心当时只有清单名字，看不出某份清单
 * 装着哪几站的片。搬进收藏中心后，挂载侧与模板靠一个手工对齐的字符串相连，
 * 正是 12-01 那次「媒体影片资料同步」面板整块静默消失的形态：改版删掉节点，
 * 挂载找不到就什么都不做，不报错、类型检查不出声、用例里也没有一条断言指着它。
 *
 * 本文件锁六件事：
 * 1. 收藏中心模板里有那块节点，且 id 与 `SITE_LIST_BROWSER_MOUNT_ID` 同源；
 * 2. 那块节点不在会被脚本整块重画的清单容器里（否则一重画就被抹掉）；
 * 3. 挂载侧只按导出的常量找节点，节点缺失时在控制台留一条指回模板的告警；
 * 4. 收藏中心页的接线仍然挂它、切走仍然收它、释放仍然拆它；
 * 5. 「按站点」这一类在模板与脚本里都到位（少了哪一处都会点不出东西）；
 * 6. 这段只剩收藏中心一个落点：撤下入口的那页已经没有清单段，「查看全部影片」也不再往那儿指。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SITE_LIST_BROWSER_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountSiteListBrowser';

const root = process.cwd();
/** 收藏中心模板：这块要落在这里。 */
const LISTS_TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/lists.html';
/** 挂载侧源码：查找键的唯一出处。 */
const MOUNT_SOURCE = 'apps/extension/src/apps/dashboard/components/mountSiteListBrowser.tsx';
/** 收藏中心的接线：负责进这一类挂载、切走收起、释放拆除。 */
const LISTS_ENTRY = 'apps/extension/src/dashboard/tabs/lists.ts';
/** 撤下入口的那页：清单段已经不在这里，不许回来。 */
const SOURCES_PAGE = 'apps/extension/src/apps/dashboard/pages/sources/SourcesPage.tsx';
/** 这几个容器由脚本整块写入内容，挂进去的东西会在重画时消失。 */
const REPAINTED_IDS = ['listsLocalContainer', 'listsMineContainer', 'listsFavContainer', 'listsSeriesContainer'];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('按站点看清单 · 收藏中心挂载点与查找键同源', () => {
  it('挂载用的标识有且只有一处定义', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const definitions = mountSource.match(/SITE_LIST_BROWSER_MOUNT_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, '标识常量应当在挂载模块里定义一次').toHaveLength(1);
    expect(SITE_LIST_BROWSER_MOUNT_ID, '标识应当是非空字符串').not.toBe('');
  });

  it('收藏中心模板里存在该挂载点，且 id 与查找键同源', () => {
    const template = readSource(LISTS_TEMPLATE);
    const matches = template.match(new RegExp(`id="${SITE_LIST_BROWSER_MOUNT_ID}"`, 'g')) ?? [];
    expect(matches, `收藏中心模板 ${LISTS_TEMPLATE} 里缺少 id 为 "${SITE_LIST_BROWSER_MOUNT_ID}" 的节点，按站点看清单不会出现`)
      .toHaveLength(1);
  });

  it('挂载点不在会被整块重画的清单容器里', () => {
    const html = readSource(LISTS_TEMPLATE);
    const mountIndex = html.indexOf(`id="${SITE_LIST_BROWSER_MOUNT_ID}"`);
    expect(mountIndex, `模板里找不到 "${SITE_LIST_BROWSER_MOUNT_ID}"`).toBeGreaterThan(-1);
    for (const repainted of REPAINTED_IDS) {
      const open = html.indexOf(`id="${repainted}"`);
      expect(open, `模板里找不到 "${repainted}"`).toBeGreaterThan(-1);
      const close = html.indexOf('</div>', open);
      expect(close, `模板里 "${repainted}" 没有闭合`).toBeGreaterThan(open);
      expect(mountIndex, `挂载点不该落在 "${repainted}" 里面，脚本重画会把它抹掉`).toBeGreaterThan(close);
    }
  });

  it('「按站点」这一类在模板里同时有入口与面板', () => {
    const html = readSource(LISTS_TEMPLATE);
    expect(html, '收藏中心要有「按站点」这个分类入口').toContain('data-subtab="sites"');
    expect(html, '收藏中心要有「按站点」那块的面板').toContain('id="lists-panel-sites"');
    expect(html, '这块要有一句人看得懂的话说明它是干什么的').toContain('撤出某一片不会删除影片');
  });
});

describe('按站点看清单 · 挂载不再静默失效', () => {
  it('查找键只引用导出的常量，不再抄一份字面量', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    expect(mountSource, '挂载应当按照 SITE_LIST_BROWSER_MOUNT_ID 找节点')
      .toContain('document.getElementById(SITE_LIST_BROWSER_MOUNT_ID)');
    expect(mountSource, '查找节点处不应再出现写死的 id 字面量').not.toMatch(/getElementById\(\s*['"`]/);
  });

  it('节点缺失时留下一条指回模板的告警', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const missingBranch = mountSource.match(/if \(!container\) \{([\s\S]*?)\n  \}/);
    expect(missingBranch, '容器缺失的分支必须存在（不许回到静默什么都不做）').not.toBeNull();
    const body = missingBranch?.[1] ?? '';
    expect(body, '容器缺失时应当在控制台留一条告警').toContain('console.warn');
    expect(body, '告警要指回缺失的标识，便于定位').toContain('SITE_LIST_BROWSER_MOUNT_ID');
    expect(body, '告警要指回模板文件').toContain(LISTS_TEMPLATE);
    expect(body, '告警之后要停在这里，不继续挂到别处').toContain('return');
  });

  it('进这一类仍然挂这块，切走仍然收起，释放仍然拆掉', () => {
    const entry = readSource(LISTS_ENTRY);
    // (?<!un) 不可省：`unmountSiteListBrowser();` 里含 `mountSiteListBrowser();` 这段子串，
    // 按字面 toContain 判会把"只拆不挂"当成通过（12-07 给「各站收藏」写同类锁时变异实测到的形态）。
    expect(entry, '进「按站点」时必须调用 mountSiteListBrowser()').toMatch(/(?<!un)mountSiteListBrowser\(\);/);
    expect(entry, '切走收藏中心或换分类时必须收起这块，别在后台空占一次清单读取').toContain('hideSiteListBrowser();');
    expect(entry, '释放收藏中心时必须调用 unmountSiteListBrowser()').toContain('unmountSiteListBrowser();');
  });

  it('这块只剩收藏中心一个落点：隐藏页没有清单段，本页入口也不再往那儿指', () => {
    // 12-07：来源资料页整页删除。原来两条"那页不许有清单段/不许引这份组件"
    // 换成"这页的文件不许存在"——文件回来就红，比读源码找字样更硬。
    expect(fs.existsSync(path.resolve(root, SOURCES_PAGE)), '「来源资料」页已删除，不该再有这份文件').toBe(false);
    const entry = readSource(LISTS_ENTRY);
    expect(entry, '「查看全部影片」不该再往已撤下入口的那页指').not.toMatch(/sourceListHash\s*\(/);
    // 光拦工具函数不够：直接抄一串 '#tab-sources/...' 字面量同样是把人送回没人导航得到的页面。
    expect(entry, '收藏中心不该再出现指向隐藏页的地址字面量').not.toContain('#tab-sources');
    expect(entry, '「查看全部影片」要落到本页的「按站点」').toContain('siteListBrowserHash(');
  });
});
