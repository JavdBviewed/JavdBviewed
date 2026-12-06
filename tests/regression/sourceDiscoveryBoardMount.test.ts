/**
 * @file sourceDiscoveryBoardMount.test.ts
 * @description 新站发现在新作品页的挂载锁：模板里有那块节点、查找键与模板同源、进页面确实调用挂载、缺节点留告警
 * @module tests/regression
 *
 * 立约原因（12-06）：这段合并卡原先只在「来源资料」页，而那页的入口已按用户要求撤下。
 * 新发现是"检订阅后有哪些新片、读过没有、要不要在本机列表里显示"的唯一去处——
 * 标已读与恢复显示只有这里能点，所以它必须待在导航得到的页面上（信息库 → 新作品）。
 * 挂载侧与模板靠一个手工对齐的字符串相连，正是 12-01 那次「媒体影片资料同步」面板
 * 整块静默消失的形态：改版删掉节点，挂载找不到就什么都不做，不报错、类型检查不出声。
 *
 * 本文件锁五件事：
 * 1. 新作品模板里有那块节点，且 id 与 `SOURCE_DISCOVERY_BOARD_MOUNT_ID` 同源；
 * 2. 那块节点不在会被脚本整块重画的容器里面（否则一重画就被抹掉）；
 * 3. 挂载侧只按导出的标识找节点，节点缺失时在控制台留一条指回模板的告警；
 * 4. 新作品页的初始化仍然挂它、切走仍然收它、释放仍然拆它；
 * 5. 这段只剩一个落点：撤下入口的那页已经没有发现段，本页也不留指向隐藏页的链接。
 *
 * 判定是源码文本级的，因此拦得住：删节点、改 id、把节点塞进列表容器、删挂载调用、
 * 把查找键改回字面量、把链接指回隐藏页这六类真实翻车写法。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SOURCE_DISCOVERY_BOARD_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountSourceDiscoveryBoard';

const root = process.cwd();
/** 新作品页模板：这块要落在这里。 */
const NEW_WORKS_TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/new-works.html';
/** 挂载侧源码：查找键的唯一出处。 */
const MOUNT_SOURCE = 'apps/extension/src/apps/dashboard/components/mountSourceDiscoveryBoard.tsx';
/** 新作品页的接线：负责进页面挂载、切走收起、释放拆除。 */
const NEW_WORKS_ENTRY = 'apps/extension/src/dashboard/tabs/newWorks.ts';
/** 撤下入口的那页：发现段已经不在这里，不许回来。 */
const SOURCES_PAGE = 'apps/extension/src/apps/dashboard/pages/sources/SourcesPage.tsx';
/** 这几个容器由脚本整块写入内容，挂进去的东西会在重画时消失。 */
const REPAINTED_IDS = ['newWorksList', 'newWorksPagination', 'newWorksStatsContainer', 'newWorksSearchCount'];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('新站发现 · 新作品页挂载点与查找键同源', () => {
  it('挂载用的标识有且只有一处定义', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const definitions = mountSource.match(/SOURCE_DISCOVERY_BOARD_MOUNT_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, '标识常量应当在挂载模块里定义一次').toHaveLength(1);
    expect(SOURCE_DISCOVERY_BOARD_MOUNT_ID, '标识应当是非空字符串').not.toBe('');
  });

  it('新作品模板里存在该挂载点，且 id 与查找键同源', () => {
    const template = readSource(NEW_WORKS_TEMPLATE);
    const matches = template.match(new RegExp(`id="${SOURCE_DISCOVERY_BOARD_MOUNT_ID}"`, 'g')) ?? [];
    expect(matches, `新作品模板 ${NEW_WORKS_TEMPLATE} 里缺少 id 为 "${SOURCE_DISCOVERY_BOARD_MOUNT_ID}" 的节点，新站发现不会出现`)
      .toHaveLength(1);
  });

  it('挂载点不在会被整块重画的容器里', () => {
    const html = readSource(NEW_WORKS_TEMPLATE);
    const mountIndex = html.indexOf(`id="${SOURCE_DISCOVERY_BOARD_MOUNT_ID}"`);
    expect(mountIndex, `模板里找不到 "${SOURCE_DISCOVERY_BOARD_MOUNT_ID}"`).toBeGreaterThan(-1);
    for (const repainted of REPAINTED_IDS) {
      const open = html.indexOf(`id="${repainted}"`);
      expect(open, `模板里找不到 "${repainted}"`).toBeGreaterThan(-1);
      // 这些容器内部要么只有注释、要么第一个 </div> 就是它自己的闭合；挂载点要落在它之后。
      const close = html.indexOf('</div>', open);
      expect(close, `模板里 "${repainted}" 没有闭合`).toBeGreaterThan(open);
      expect(mountIndex, `挂载点不该落在 "${repainted}" 里面，脚本重画会把它抹掉`).toBeGreaterThan(close);
    }
  });

  it('挂载点上方有一句给人看的说明，不是一个匿名空容器', () => {
    const html = readSource(NEW_WORKS_TEMPLATE);
    const mountIndex = html.indexOf(`id="${SOURCE_DISCOVERY_BOARD_MOUNT_ID}"`);
    const before = html.slice(Math.max(0, mountIndex - 1200), mountIndex);
    expect(before, '这块要有一句话告诉用户这里是新站发现，别让人以为页面只有 JavDB 列表').toContain('新站发现');
  });
});

describe('新站发现 · 挂载不再静默失效', () => {
  it('查找键只引用导出的常量，不再抄一份字面量', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    expect(mountSource, '挂载应当按照 SOURCE_DISCOVERY_BOARD_MOUNT_ID 找节点')
      .toContain('document.getElementById(SOURCE_DISCOVERY_BOARD_MOUNT_ID)');
    expect(mountSource, '查找节点处不应再出现写死的 id 字面量').not.toMatch(/getElementById\(\s*['"`]/);
  });

  it('节点缺失时留下一条指回模板的告警', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const missingBranch = mountSource.match(/if \(!container\) \{([\s\S]*?)\n  \}/);
    expect(missingBranch, '容器缺失的分支必须存在（不许回到静默什么都不做）').not.toBeNull();
    const body = missingBranch?.[1] ?? '';
    expect(body, '容器缺失时应当在控制台留一条告警').toContain('console.warn');
    expect(body, '告警要指回缺失的标识，便于定位').toContain('SOURCE_DISCOVERY_BOARD_MOUNT_ID');
    expect(body, '告警要指回模板文件').toContain(NEW_WORKS_TEMPLATE);
    expect(body, '告警之后要停在这里，不继续挂到别处').toContain('return');
  });

  it('进新作品仍然挂这块，切走仍然收起，释放仍然拆掉', () => {
    const entry = readSource(NEW_WORKS_ENTRY);
    // 只数真正的挂载调用：`unmountSourceDiscoveryBoard();` 里也含 "mountSourceDiscoveryBoard();"，
    // 用 toContain 会让"删掉挂载、只留释放"这种翻车写法蒙过去。
    const mounts = entry.match(/(?<![A-Za-z])mountSourceDiscoveryBoard\(\);/g) ?? [];
    expect(mounts.length, '新作品页进页面（激活或恢复）时必须各自挂一次这块').toBeGreaterThanOrEqual(2);
    expect(entry, '切走新作品时必须收起这块，别在后台空转发现列表的读取').toContain('hideSourceDiscoveryBoard();');
    expect(entry, '释放新作品时必须仍然调用 unmountSourceDiscoveryBoard()').toContain('unmountSourceDiscoveryBoard();');
  });

  it('这块只剩新作品一个落点：隐藏页没有发现段，新作品页也不留指向隐藏页的链接', () => {
    const pageSource = readSource(SOURCES_PAGE);
    expect(pageSource, '「来源资料」页的分段名单里不该再有 discoveries（新站发现已搬到新作品页）')
      .not.toMatch(/'discoveries'/);
    const template = readSource(NEW_WORKS_TEMPLATE);
    expect(template, '新作品页不该再往已撤下入口的页面指链接').not.toContain('#tab-sources');
    expect(template, '新作品页要把这段说清楚给用户看').toContain('新站发现');
  });
});
