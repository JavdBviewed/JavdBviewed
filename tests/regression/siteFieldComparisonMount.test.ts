/**
 * @file siteFieldComparisonMount.test.ts
 * @description 各站对照在番号库页的挂载锁：模板里有那块节点、查找键与模板同源、进页面确实挂它、缺节点留可定位告警
 * @module tests/regression
 *
 * 立约原因（12-07）：这块是这次换宿主的落点，它靠一个手工对齐的字符串与模板相连，
 * 正是 12-01 那次「媒体影片资料同步」面板整块静默消失的形态：改版删掉节点，挂载找不到就什么都不做，
 * 不报错、类型检查不出声、用例里也没有一条断言指着它。同一家族那两处都配了这种锁
 * （`actorSubscriptionManagerMount.test.ts`、`sourceDiscoveryBoardMount.test.ts`、`siteListBrowserMount.test.ts`），
 * 新落点不能少。
 *
 * 本文件锁五件事：
 * 1. 番号库模板里有那块节点，且 id 与 `SITE_FIELD_COMPARISON_MOUNT_ID` 同源；
 * 2. 那块节点不在会被脚本整块重画的容器里面（否则一重画就被抹掉）；
 * 3. 挂载侧只按导出的标识找节点，节点缺失时在控制台留一条指回模板的告警；
 * 4. 番号库页的接线仍然挂它、切走仍然收它、释放仍然拆它，并且释放时把会话读数一起丢掉；
 * 5. 这块只在番号库页这一处挂载——被发送方挡住的两侧（内容页、popup）一个字都不许出现它。
 *
 * 判定是源码文本级的，因此拦得住：删节点、改 id、把节点塞进列表容器、删挂载调用、
 * 把查找键改回字面量、把缺节点分支的告警删掉这六类真实翻车写法；
 * 拦不住把这块挪去别的 Dashboard 页面（本锁只认 records 这一页的模板与接线）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SITE_FIELD_COMPARISON_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountSiteFieldComparison';

const root = process.cwd();
/** 番号库页模板：这块要落在这里。 */
const RECORDS_TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/records.html';
/** 挂载侧源码：查找键的唯一出处。 */
const MOUNT_SOURCE = 'apps/extension/src/apps/dashboard/components/mountSiteFieldComparison.tsx';
/** 番号库页的接线：负责进页面挂载、切走收起、释放拆除。 */
const RECORDS_ENTRY = 'apps/extension/src/dashboard/tabs/records.ts';
/** 这几个容器由脚本整块写入内容，挂进去的东西会在重画时消失。 */
const REPAINTED_IDS = ['videoList', 'recordsStatsContainer', 'advConditions', 'searchResultCount', 'batchOperations'];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('各站对照 · 番号库页挂载点与查找键同源', () => {
  it('挂载用的标识有且只有一处定义', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const definitions = mountSource.match(/SITE_FIELD_COMPARISON_MOUNT_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, '标识常量应当在挂载模块里定义一次').toHaveLength(1);
    expect(SITE_FIELD_COMPARISON_MOUNT_ID, '标识应当是非空字符串').not.toBe('');
  });

  it('番号库模板里存在该挂载点，且 id 与查找键同源', () => {
    const template = readSource(RECORDS_TEMPLATE);
    const matches = template.match(new RegExp(`id="${SITE_FIELD_COMPARISON_MOUNT_ID}"`, 'g')) ?? [];
    expect(matches, `番号库模板 ${RECORDS_TEMPLATE} 里缺少 id 为 "${SITE_FIELD_COMPARISON_MOUNT_ID}" 的节点，各站对照不会出现`)
      .toHaveLength(1);
    // 标题与一句说明住在模板里，用户不看代码也知道这块是干什么的。
    expect(template).toContain('各站记成什么');
    expect(template).toContain('不点查询不会去读');
  });

  it('挂载点不在会被整块重画的容器里', () => {
    const html = readSource(RECORDS_TEMPLATE);
    const mountIndex = html.indexOf(`id="${SITE_FIELD_COMPARISON_MOUNT_ID}"`);
    expect(mountIndex, `模板里找不到 "${SITE_FIELD_COMPARISON_MOUNT_ID}"`).toBeGreaterThan(-1);
    for (const repainted of REPAINTED_IDS) {
      const open = html.indexOf(`id="${repainted}"`);
      expect(open, `模板里找不到 "${repainted}"`).toBeGreaterThan(-1);
      // 这些容器内部只有注释，第一个闭合标签就是它自己的收尾；挂载点要落在它之后。
      const closeList = html.indexOf('</ul>', open);
      const closeDiv = html.indexOf('</div>', open);
      const candidates = [closeList, closeDiv].filter(index => index > open);
      const close = Math.min(...candidates);
      expect(close, `模板里 "${repainted}" 没有闭合`).toBeGreaterThan(open);
      expect(mountIndex, `挂载点不该落在 "${repainted}" 里面，脚本重画会把它抹掉`).toBeGreaterThan(close);
    }
  });
});

describe('各站对照 · 挂载不再静默失效', () => {
  it('查找键只引用导出的常量，不再抄一份字面量', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    expect(mountSource, '挂载应当按照 SITE_FIELD_COMPARISON_MOUNT_ID 找节点')
      .toContain('document.getElementById(SITE_FIELD_COMPARISON_MOUNT_ID)');
    expect(mountSource, '查找节点处不应再出现写死的 id 字面量').not.toMatch(/getElementById\(\s*['"`]/);
  });

  it('节点缺失时留下一条指回模板的告警', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const missingBranch = mountSource.match(/if \(!container\) \{([\s\S]*?)\n  \}/);
    expect(missingBranch, '容器缺失的分支必须存在（不许回到静默什么都不做）').not.toBeNull();
    const body = missingBranch?.[1] ?? '';
    expect(body, '容器缺失时应当在控制台留一条告警').toContain('console.warn');
    expect(body, '告警要指回缺失的标识，便于定位').toContain('SITE_FIELD_COMPARISON_MOUNT_ID');
    expect(body, '告警要指回模板文件').toContain(RECORDS_TEMPLATE);
    expect(body, '告警之后要停在这里，不继续挂到别处').toContain('return');
  });

  it('进番号库仍然挂这块，切走仍然收起，释放仍然拆掉并丢掉会话读数', () => {
    const entry = readSource(RECORDS_ENTRY);
    expect(entry, '番号库页进页面时必须调用 mountSiteFieldComparison()').toContain('mountSiteFieldComparison();');
    expect(entry, '切走番号库时必须收起这块').toContain('hideSiteFieldComparison();');
    expect(entry, '释放番号库时必须拆掉这块').toContain('unmountSiteFieldComparison();');
    const mountSource = readSource(MOUNT_SOURCE);
    expect(mountSource, '释放时要清掉这块的会话读数').toContain('clearSiteFieldComparison()');
    expect(mountSource).toContain('resetSiteFieldComparisonView()');
  });

  it('这条链只挂在 Dashboard 顶层这一处：内容页与 popup 一个字都不出现', () => {
    for (const [label, source] of [
      ['原站详情面板', 'apps/extension/src/features/workMetadata/content/sharedMovieInfo.ts'],
      ['原站状态卡片', 'apps/extension/src/features/workMetadata/content/movieStatusCards.ts'],
      ['popup', 'apps/extension/src/popup/popup.ts'],
    ] as const) {
      if (!fs.existsSync(path.resolve(root, source))) continue;
      const text = readSource(source);
      expect(text, `${label} 里出现了各站对照：那条链在发送方就被挡，读不出东西`).not.toMatch(/siteFieldComparison|SITE_FIELD_COMPARISON/);
    }
  });
});
