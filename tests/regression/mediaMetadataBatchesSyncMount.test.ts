/**
 * @file mediaMetadataBatchesSyncMount.test.ts
 * @description 资料确认批次在数据同步页的挂载锁：模板里有那块节点、查找键与模板同源、节点不会被站点视图整块重画抹掉、缺节点时留告警
 * @module tests/regression
 *
 * 立约原因（12-04 用户在同步页看不到「媒体影片资料同步」那一批任务）：
 * 12-01 数据同步页改版（`a70588390`）连同旧版页面一起删掉了 `<div id="media-metadata-sync-tasks">`，
 * 而挂载侧仍是 `document.getElementById('media-metadata-sync-tasks')` + 找不到就什么都不做。
 * 一次改版于是让面板整块静默消失：不报错、类型检查不出声、旧用例里也没有一条断言指着它——
 * 两边靠一个手工对齐的字符串标识相连，谁删谁改都不触发任何检查。
 * 规约要求这一页出现该面板：`.trellis/spec/frontend/media-metadata-batches.md:28`
 * （设置页与数据同步页显示同一批父批次），面板的必需覆盖见同文件 :55。
 *
 * 本文件锁五件事：
 * 1. 同步页模板里必须有那块节点，且它的 id 与 `MEDIA_METADATA_SYNC_MOUNT_ID` 是同一个值；
 * 2. 那块节点必须与站点视图平级——站点视图每次重画都整块替换内容，面板放进去就会被抹掉；
 * 3. 挂载侧只许按导出的常量找节点，不许再抄一份字面量（抄了就等于回到两处手工对齐）；
 * 4. 容器缺失时必须留一条可定位的告警，不许回到静默什么都不做；
 * 5. 进同步页的那条调用还在，删调用同样会让面板无声消失。
 *
 * 判定是**源码文本级**的，不解析 DOM 也不做类型分析，因此：
 * - 拦得住删节点、改 id、把面板塞进站点视图那一行里、把查找键改回字面量、删掉挂载调用这五类真实翻车写法；
 * - 拦不住把面板挪去别的页面（本锁只认这一页的模板），或在别的模板里再造同名 id 之外的绕法——那属 review 面。
 * - 平级那条靠「站点视图是空壳一行」这个既成事实推出：模板里只要有人往视图行里塞子节点，这条就红。
 *
 * 12-13：站点卡改成整卡入口，单站视图（`#sync-site-detail`）随整页切换一起删掉了，
 * 站点视图只剩总览这一块；面板因此不再需要被谁隐藏——它一直跟总览平级、一直可见。
 *
 * MUTATION NOTES（12-04 变异验证读数，探针都是临时植入 → 本文件红 → 当场还原）：
 * - M1 删掉模板里 `<div id="media-metadata-sync-tasks"></div>` 一行（= 12-01 那次翻车）→ **3 条红**
 *   （模板缺节点 / 平级那条找不到节点 / 白名单里少了模板）。
 * - M2 只把模板里的 id 改个名 → **2 条红**（模板缺节点 / 平级）。
 * - M3 把那块节点塞进站点视图那一行里 → **1 条红**（平级那条报出视图不再是空壳）。
 * - M4 挂载侧改回 `getElementById('media-metadata-sync-tasks')` 字面量 → **1 条红**（查找键不许抄字面量）。
 * - M5 把缺节点分支连同告警一起删掉，恢复成 `if (container && !root)` → **1 条红**（缺节点必须留告警）。
 * - M6 删掉同步页初始化里的 `mountMediaMetadataBatches();` 调用 → **1 条红**（调用还在）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEDIA_METADATA_SYNC_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountMediaMetadataBatches';

const root = process.cwd();

/** 同步页模板：面板要落在这里。 */
const SYNC_TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/sync.html';
/** 挂载侧源码：查找键的唯一出处。 */
const MOUNT_SOURCE = 'apps/extension/src/apps/dashboard/components/mountMediaMetadataBatches.tsx';
/** 进同步页的接线：负责调用挂载与释放。 */
const SYNC_ENTRY = 'apps/extension/src/dashboard/dataSync/index.ts';
/** 站点视图那块，整块由脚本重画，面板不能挂在它里面。 */
const SITE_VIEW_IDS = ['sync-site-overview'];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

function linesOf(relativePath: string): string[] {
  return readSource(relativePath).split(/\r?\n/);
}

/** 取模板里某个 id 所在的那一行；找不到返回 undefined，由调用方给出可读报错。 */
function lineWithId(lines: string[], id: string): string | undefined {
  return lines.find(line => line.includes(`id="${id}"`));
}

describe('资料确认批次 · 同步页挂载点与查找键同源', () => {
  it('挂载用的标识有且只有一处定义，且不写进界面文案', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const definitions = mountSource.match(/MEDIA_METADATA_SYNC_MOUNT_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, '标识常量应当在挂载模块里定义一次').toHaveLength(1);
    expect(MEDIA_METADATA_SYNC_MOUNT_ID, '标识应当是非空字符串').not.toBe('');
  });

  it('同步页模板里存在该挂载点，且 id 与挂载查找键同源', () => {
    const template = readSource(SYNC_TEMPLATE);
    const matches = template.match(new RegExp(`id="${MEDIA_METADATA_SYNC_MOUNT_ID}"`, 'g')) ?? [];
    expect(matches, `同步页模板 ${SYNC_TEMPLATE} 里缺少 id 为 "${MEDIA_METADATA_SYNC_MOUNT_ID}" 的节点，媒体影片资料同步不会出现`)
      .toHaveLength(1);
  });

  it('挂载点与站点视图平级，不会被整块重画抹掉', () => {
    const lines = linesOf(SYNC_TEMPLATE);
    const mountLine = lineWithId(lines, MEDIA_METADATA_SYNC_MOUNT_ID);
    expect(mountLine, `模板里找不到 "${MEDIA_METADATA_SYNC_MOUNT_ID}"`).toBeDefined();
    // 模板根节点是 <div class="card sync-page">，它的直接子节点缩进两格。
    const indent = mountLine?.match(/^[ \t]*/)?.[0] ?? '';
    expect(indent, `挂载点应当与站点视图平级（两格缩进），当前缩进 "${indent}"`).toBe('  ');

    for (const viewId of SITE_VIEW_IDS) {
      const viewLine = lineWithId(lines, viewId);
      expect(viewLine, `模板里找不到站点视图 "${viewId}"`).toBeDefined();
      // 站点视图是空壳一行、内容由脚本整块写入；一旦它带上静态子节点，
      // 挂在它内部的任何东西都会在重画时消失，所以这里连带把它钉成空壳。
      const isEmptyShell = /^<div[^>]*><\/div>$/.test((viewLine ?? '').trim());
      expect(isEmptyShell, `站点视图 "${viewId}" 必须是空壳一行，否则它会整块替换掉挂在其中的内容`)
        .toBe(true);
    }
  });
});

describe('资料确认批次 · 挂载不再静默失效', () => {
  it('查找键只引用导出的常量，不再抄一份字面量', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    expect(mountSource, '挂载应当按照 MEDIA_METADATA_SYNC_MOUNT_ID 找节点')
      .toContain('document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)');
    expect(mountSource, '查找节点处不应再出现写死的 id 字面量').not.toMatch(/getElementById\(\s*['"`]/);
  });

  it('节点缺失时留下一条指回模板的告警', () => {
    const mountSource = readSource(MOUNT_SOURCE);
    const missingBranch = mountSource.match(/if \(!container\) \{([\s\S]*?)\n  \}/);
    expect(missingBranch, '容器缺失的分支必须存在（不许回到静默什么都不做）').not.toBeNull();
    const body = missingBranch?.[1] ?? '';
    expect(body, '容器缺失时应当在控制台留一条告警').toContain('console.warn');
    expect(body, '告警要指回缺失的标识，便于定位').toContain('MEDIA_METADATA_SYNC_MOUNT_ID');
    expect(body, '告警之后要停在这里，不继续挂到别处').toContain('return');
  });

  it('进同步页仍然调用挂载，退出仍然释放', () => {
    const entry = readSource(SYNC_ENTRY);
    const initStart = entry.indexOf('export async function initDataSyncSection');
    expect(initStart, '找不到数据同步页的初始化入口').toBeGreaterThan(-1);
    const rest = entry.slice(initStart);
    const initBody = rest.slice(0, rest.indexOf('\n}'));
    expect(initBody, '同步页初始化里必须仍然调用 mountMediaMetadataBatches()').toContain('mountMediaMetadataBatches();');
    expect(entry, '离开同步页时必须仍然调用 unmountMediaMetadataBatches()').toContain('unmountMediaMetadataBatches();');
  });
});

describe('资料确认批次 · 标识不在源码里第二处抄写', () => {
  it('apps/extension/src 下只有模板与常量定义处提到这个标识', () => {
    const srcDir = path.resolve(root, 'apps/extension/src');
    const hits: string[] = [];
    const visit = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          visit(absolute);
          continue;
        }
        if (!/\.(ts|tsx|html)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) continue;
        const source = fs.readFileSync(absolute, 'utf8');
        if (source.includes(MEDIA_METADATA_SYNC_MOUNT_ID)) {
          hits.push(path.relative(root, absolute).replace(/\\/g, '/'));
        }
      }
    };
    visit(srcDir);
    // 允许的两处：同步页模板（提供节点）+ 挂载模块（定义常量与告警文案）。
    expect(hits.sort()).toEqual([SYNC_TEMPLATE, MOUNT_SOURCE].sort());
  });
});

describe('资料确认批次 · 只出现在站点总览旁边，不混进站点视图', () => {
  const viewSource = readSource('apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts');

  it('整页切换已经删掉：视图不再抢这块面板的可见性', () => {
    // 12-13 之前，进单站视图时这块要收起来；现在没有整站画面可切，
    // 谁再来隐藏它就是把一整块面板又藏起来一次。
    expect(viewSource, '站点视图又去动这块面板的可见性了').not.toContain('MEDIA_METADATA_SYNC_MOUNT_ID');
    expect(viewSource, '站点视图里不该再有"把全局任务藏起来"的写法').not.toMatch(/globalTasks/);
  });

  it('这块不在站点视图内部，靠的是平级挂载', () => {
    const html = readSource('apps/extension/src/dashboard/partials/tabs/sync.html');
    const mountIndex = html.indexOf('id="media-metadata-sync-tasks"');
    const overviewIndex = html.indexOf('id="sync-site-overview"');
    expect(mountIndex).toBeGreaterThan(-1);
    expect(overviewIndex).toBeGreaterThan(-1);
    // 挂载点在站点视图之后（平级），不在其内部
    expect(mountIndex).toBeGreaterThan(overviewIndex);
    expect(html.slice(overviewIndex, mountIndex)).toContain('</div>');
  });
});
