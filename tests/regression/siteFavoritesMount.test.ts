/**
 * @file siteFavoritesMount.test.ts
 * @description 「各站的拓展收藏」在收藏中心的挂载锁：模板有那块节点、查找键与模板同源、进这一类确实挂载、缺节点留可定位告警、只走现成两条消息
 * @module tests/regression
 *
 * 立约原因（12-07 补回缺口二）：这段汇总原先只在已整页删除的「来源资料」页里
 * （pages/sources/SourceFavorites.tsx）。删页之后站点上的"收藏到拓展"按钮还在，
 * 却没有任何界面看得到收藏了什么、也没法在那里取消——这是"能力还在、入口没了"的另一种形态。
 * 补回收藏中心时，挂载侧与模板又靠一个手工对齐的字符串相连，
 * 正是 12-01「媒体影片资料同步」面板因模板删了节点而整块静默消失的那个形态：
 * 改版删掉宿主节点，挂载找不到就什么都不做，不报错、类型检查不出声、用例里也没有一条断言指着它。
 *
 * 现在锁八件事，逐条写清拦得住什么、拦不住什么：
 * 1. 标识常量只在挂载模块里定义一次（拦得住：换个名字两处不同步；拦不住：两处都换成同一个别的拼法）；
 * 2. 收藏中心模板里存在该挂载点且只有一处（拦得住：模板删掉或复制这块节点；
 *    拦不住：把节点搬进会被脚本整块重画的容器——那由第 3 条管）；
 * 3. 挂载点不在脚本会整块重写的清单容器里（拦得住：挂进 listsLocalContainer 这类容器，一重画就没）；
 * 4. 「各站收藏」这一类在模板里同时有入口、面板和一句人看得懂的说明（拦得住：只加按钮不加面板，或反过来）；
 * 5. 查找键只引用导出的常量、缺节点时留一条指回模板的告警（拦得住：回到静默什么都不做）；
 * 6. 收藏中心的接线仍然进这一类挂载、切走收起、释放拆掉（拦得住：删掉任一处调用，让这块在后台空转或永不拆）；
 * 7. 旧地址 #tab-sources/favorites 必须落到收藏中心这一类，且页内接线认这个地址
 *    （拦得住：转发改回番号库、或改了子路径却忘了改页内判断；拦不住：别处再抄一份地址字面量——由冻结锁管）；
 * 8. 这块只读现成的两条消息，不许顺手新增消息类型（拦得住：在产品代码里写第三条 SITE_MOVIE:* 消息；
 *    拦不住：改动后台已有的消息处理逻辑，那要靠用例评审与协议测试）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SITE_FAVORITES_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountSiteFavorites';

const root = process.cwd();
/** 收藏中心模板：这块要落在这里。 */
const LISTS_TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/lists.html';
/** 挂载侧源码：查找键的唯一出处。 */
const MOUNT_SOURCE = 'apps/extension/src/apps/dashboard/components/mountSiteFavorites.tsx';
/** 列表内容组件：只该用它带来那两条现成消息。 */
const FAVORITES_COMPONENT = 'apps/extension/src/apps/dashboard/components/SiteFavorites.tsx';
/** 收藏中心的接线：负责进这一类挂载、切走收起、释放拆除，并认旧地址转来的子路径。 */
const LISTS_ENTRY = 'apps/extension/src/dashboard/tabs/lists.ts';
/** 旧地址转发表。 */
const NAV_MODEL = 'apps/extension/src/dashboard/tabs/navModel.ts';
/** 收藏中心地址的出处（这一类的子路径标识）。 */
const NAVIGATION_UTIL = 'apps/extension/src/shared/utils/siteListNavigation.ts';
/** 这几个容器由脚本整块写入内容，挂进去的东西会在重画时消失。 */
const REPAINTED_IDS = ['listsLocalContainer', 'listsMineContainer', 'listsFavContainer', 'listsSeriesContainer'];

function readSource(relativePath: string): string {
  return readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('各站的拓展收藏 · 收藏中心挂载点与查找键同源', () => {
  it('挂载用的标识有且只有一处定义', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const definitions = mountSource.match(/SITE_FAVORITES_MOUNT_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, '标识常量应当在挂载模块里定义一次').toHaveLength(1);
    expect(SITE_FAVORITES_MOUNT_ID, '标识应当是非空字符串').not.toBe('');
  });

  it('收藏中心模板里存在该挂载点，且 id 与查找键同源', () => {
    const template = readSource(LISTS_TEMPLATE);
    const matches = template.match(new RegExp(`id="${SITE_FAVORITES_MOUNT_ID}"`, 'g')) ?? [];
    expect(matches, `收藏中心模板 ${LISTS_TEMPLATE} 里缺少 id 为 "${SITE_FAVORITES_MOUNT_ID}" 的节点，各站的拓展收藏不会出现`)
      .toHaveLength(1);
  });

  it('挂载点不在会被整块重画的清单容器里', () => {
    const html = readSource(LISTS_TEMPLATE);
    const mountIndex = html.indexOf(`id="${SITE_FAVORITES_MOUNT_ID}"`);
    expect(mountIndex, `模板里找不到 "${SITE_FAVORITES_MOUNT_ID}"`).toBeGreaterThan(-1);
    for (const repainted of REPAINTED_IDS) {
      const open = html.indexOf(`id="${repainted}"`);
      expect(open, `模板里找不到 "${repainted}"`).toBeGreaterThan(-1);
      const close = html.indexOf('</div>', open);
      expect(close, `模板里 "${repainted}" 没有闭合`).toBeGreaterThan(open);
      expect(mountIndex, `挂载点不该落在 "${repainted}" 里面，脚本重画会把它抹掉`).toBeGreaterThan(close);
    }
  });

  it('「各站收藏」这一类在模板里同时有入口、面板与一句人看得懂的话', () => {
    const html = readSource(LISTS_TEMPLATE);
    expect(html, '收藏中心要有「各站收藏」这个分类入口').toContain('data-subtab="favorites"');
    expect(html, '收藏中心要有「各站收藏」那块的面板').toContain('id="lists-panel-favorites"');
    expect(html, '这块要讲清取消会应用到同一部片的其它来源').toContain('取消收藏会应用到这一组');
    expect(html, '这块要讲清各站自己页面上的收藏互不影响').toContain('各站自己页面上的收藏互不影响');
  });
});

describe('各站的拓展收藏 · 挂载不再静默失效', () => {
  it('查找键只引用导出的常量，不再抄一份字面量', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    expect(mountSource, '挂载应当按照 SITE_FAVORITES_MOUNT_ID 找节点')
      .toContain('document.getElementById(SITE_FAVORITES_MOUNT_ID)');
    expect(mountSource, '查找节点处不应再出现写死的 id 字面量').not.toMatch(/getElementById\(\s*['"`]/);
  });

  it('节点缺失时留下一条指回模板的告警', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const missingBranch = mountSource.match(/if \(!container\) \{([\s\S]*?)\n  \}/);
    expect(missingBranch, '容器缺失的分支必须存在（不许回到静默什么都不做）').not.toBeNull();
    const body = missingBranch?.[1] ?? '';
    expect(body, '容器缺失时应当在控制台留一条告警').toContain('console.warn');
    expect(body, '告警要指回缺失的标识，便于定位').toContain('SITE_FAVORITES_MOUNT_ID');
    expect(body, '告警要指回模板文件').toContain(LISTS_TEMPLATE);
    expect(body, '告警之后要停在这里，不继续挂到别处').toContain('return');
  });

  it('进这一类仍然挂这块，切走仍然收起，释放仍然拆掉', () => {
    const entry = readSource(LISTS_ENTRY);
    // (?<!un) 是必需的：`unmountSiteFavorites();` 里含 `mountSiteFavorites();` 这段子串，
    // 早先按字面 toContain 判会把"只拆不挂"当成通过（12-07 变异验证实测：把挂载调用换成收起，本锁仍绿）。
    // 拦得住：删掉/换掉进入这一类时的挂载调用；拦不住：把挂载挪到别的方法里（那仍算挂着，行为不变）。
    expect(entry, '进「各站收藏」时必须调用 mountSiteFavorites()').toMatch(/(?<!un)mountSiteFavorites\(\);/);
    expect(entry, '切走收藏中心或换分类时必须收起这块，别在后台空扫一遍收藏').toContain('hideSiteFavorites();');
    expect(entry, '释放收藏中心时必须调用 unmountSiteFavorites()').toContain('unmountSiteFavorites();');
    expect(entry, '这一类的面板要一起进隐藏/显示名单').toContain("favorites: 'lists-panel-favorites'");
  });
});

describe('各站的拓展收藏 · 旧地址有家，消息不外扩', () => {
  it('旧地址 #tab-sources/favorites 转到收藏中心这一类，页内接线认同一个子路径', () => {
    const nav = readSource(NAV_MODEL);
    expect(nav, '旧收藏地址不许再指回番号库（那不是它的家）').not.toMatch(/favorites:\s*'tab-records'/);
    const navigation = readSource(NAVIGATION_UTIL);
    expect(navigation, '这一类的地址与页内标识要出自同一处').toContain("SITE_FAVORITES_SUB_PATH = 'favorites'");
    // 12-13 锚点改名后，地址的页签段不再写死字面量，而是取锚点表里的收藏中心 slug：
    // 这里钉住「地址 = 同一个 base + 同一个子路径常量」，base 必须来自 toTabSlug。
    expect(navigation, '地址要由同一处 base 拼出').toContain('${listsHashBase()}/${SITE_FAVORITES_SUB_PATH}');
    expect(navigation, 'base 要从锚点表取收藏中心的 slug').toContain("toTabSlug('tab-lists')");
    const entry = readSource(LISTS_ENTRY);
    expect(entry, '页内接线要按同一处标识认这一类').toContain('SITE_FAVORITES_SUB_PATH');
    expect(entry, '页内接线要按地址切到这一类').toContain('parseSiteFavoritesHash(location.hash)');
  });

  it('这块只读现成的两条消息，没有顺手加新类型', () => {
    const component = readSource(FAVORITES_COMPONENT);
    const messages = [...component.matchAll(/'SITE_[A-Z]+:[A-Z_]+'/g)].map(match => match[0]).sort();
    expect(messages, '各站收藏只该用 QUERY_FAVORITES 读、SET_FAVORITE 取消').toEqual(
      ["'SITE_MOVIE:QUERY_FAVORITES'", "'SITE_MOVIE:SET_FAVORITE'"]);
  });
});
