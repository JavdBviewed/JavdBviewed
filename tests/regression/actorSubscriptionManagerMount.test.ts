/**
 * @file actorSubscriptionManagerMount.test.ts
 * @description 演员订阅管理在演员库页的挂载锁：模板里有那块节点、查找键与模板同源、进页面确实调用挂载、缺节点留告警
 * @module tests/regression
 *
 * 立约原因：这块是 12-06 从「来源资料」页搬到演员库页的，它不是一个可选的面板 ——
 * 后台只要有一条在跑的演员订阅计划就会建一条每 1 分钟一次的闹钟
 * （`apps/background/sourceSubscriptionRuntime.ts` 的 `periodInMinutes: 1`），
 * 改频率／暂停／停止只有这块能点。挂载侧与模板靠一个手工对齐的字符串相连，
 * 正是 12-01 那次「媒体影片资料同步」面板整块静默消失的形态：改版删掉节点，
 * 挂载找不到就什么都不做，不报错、类型检查不出声、用例里也没有一条断言指着它。
 *
 * 本文件锁四件事：
 * 1. 演员库模板里有那块节点，且 id 与 `ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID` 同源；
 * 2. 那块节点不在会被脚本整块重画的容器里面（否则一重画就被抹掉）；
 * 3. 挂载侧只按导出的常量找节点，节点缺失时在控制台留一条指回模板的告警；
 * 4. 演员库页的初始化仍然挂它、切走仍然收它、释放仍然拆它。
 *
 * 判定是源码文本级的，因此拦得住：删节点、改 id、把节点塞进列表容器、删挂载调用、
 * 把查找键改回字面量这五类真实翻车写法；拦不住把这块挪去别的页面（本锁只认这一页的模板）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountActorSubscriptionManager';

const root = process.cwd();
/** 演员库页模板：这块要落在这里。 */
const ACTORS_TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/actors.html';
/** 挂载侧源码：查找键的唯一出处。 */
const MOUNT_SOURCE = 'apps/extension/src/apps/dashboard/components/mountActorSubscriptionManager.tsx';
/** 演员库页的接线：负责进页面挂载、切走收起、释放拆除。 */
const ACTORS_ENTRY = 'apps/extension/src/dashboard/tabs/actors.ts';
/** 这几个容器由脚本整块写入内容，挂进去的东西会在重画时消失。 */
const REPAINTED_IDS = ['actorListContainer', 'actorPaginationContainer', 'actorStatsContainer'];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('演员订阅管理 · 演员库页挂载点与查找键同源', () => {
  it('挂载用的标识有且只有一处定义', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const definitions = mountSource.match(/ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, '标识常量应当在挂载模块里定义一次').toHaveLength(1);
    expect(ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID, '标识应当是非空字符串').not.toBe('');
  });

  it('演员库模板里存在该挂载点，且 id 与查找键同源', () => {
    const template = readSource(ACTORS_TEMPLATE);
    const matches = template.match(new RegExp(`id="${ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID}"`, 'g')) ?? [];
    expect(matches, `演员库模板 ${ACTORS_TEMPLATE} 里缺少 id 为 "${ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID}" 的节点，演员订阅管理不会出现`)
      .toHaveLength(1);
  });

  it('挂载点不在会被整块重画的容器里', () => {
    const html = readSource(ACTORS_TEMPLATE);
    const mountIndex = html.indexOf(`id="${ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID}"`);
    expect(mountIndex, `模板里找不到 "${ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID}"`).toBeGreaterThan(-1);
    for (const repainted of REPAINTED_IDS) {
      const open = html.indexOf(`id="${repainted}"`);
      expect(open, `模板里找不到 "${repainted}"`).toBeGreaterThan(-1);
      // 这几个容器内部只有注释，第一个 </div> 就是它自己的闭合；挂载点要落在它之后。
      const close = html.indexOf('</div>', open);
      expect(close, `模板里 "${repainted}" 没有闭合`).toBeGreaterThan(open);
      expect(mountIndex, `挂载点不该落在 "${repainted}" 里面，脚本重画会把它抹掉`).toBeGreaterThan(close);
    }
  });
});

describe('演员订阅管理 · 挂载不再静默失效', () => {
  it('查找键只引用导出的常量，不再抄一份字面量', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    expect(mountSource, '挂载应当按照 ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID 找节点')
      .toContain('document.getElementById(ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID)');
    expect(mountSource, '查找节点处不应再出现写死的 id 字面量').not.toMatch(/getElementById\(\s*['"`]/);
  });

  it('节点缺失时留下一条指回模板的告警', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const missingBranch = mountSource.match(/if \(!container\) \{([\s\S]*?)\n  \}/);
    expect(missingBranch, '容器缺失的分支必须存在（不许回到静默什么都不做）').not.toBeNull();
    const body = missingBranch?.[1] ?? '';
    expect(body, '容器缺失时应当在控制台留一条告警').toContain('console.warn');
    expect(body, '告警要指回缺失的标识，便于定位').toContain('ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID');
    expect(body, '告警要指回模板文件').toContain(ACTORS_TEMPLATE);
    expect(body, '告警之后要停在这里，不继续挂到别处').toContain('return');
  });

  it('进演员库仍然挂这块，切走仍然收起，释放仍然拆掉', () => {
    const entry = readSource(ACTORS_ENTRY);
    expect(entry, '演员库页初始化时必须仍然调用 mountActorSubscriptionManager()').toContain('mountActorSubscriptionManager();');
    expect(entry, '切走演员库时必须收起这块，别在后台空转每两秒一次的读取').toContain('hideActorSubscriptionManager();');
    expect(entry, '释放演员库时必须仍然调用 unmountActorSubscriptionManager()').toContain('unmountActorSubscriptionManager();');
  });

  it('这块只出现在演员库页：来源资料页已整页删除，订阅段只剩这一个落点', () => {
    // 12-07 该页随「砍了吧」整页删掉。原先这条是读那页源码断"分段名单里没有 subscriptions"，
    // 现在直接断这页的文件不存在——比原来更硬：文件回来就红。
    expect(fs.existsSync(path.resolve(root, 'apps/extension/src/apps/dashboard/pages/sources/SourcesPage.tsx')),
      '「来源资料」页已删除，不该再有这份文件').toBe(false);
    expect(readSource(ACTORS_TEMPLATE), '演员库页要把这段说清楚给用户看').toContain('演员订阅管理');
  });
});
