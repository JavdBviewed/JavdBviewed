/**
 * @file syncHostNodesSingleSource.test.ts
 * @description 宿主节点同源锁（判例四连的通用版）：凡按标识找宿主节点的渲染/挂载函数，该标识必须一处定义、模板里真有那块节点
 * @module tests/regression
 *
 * 立约原因：这一族翻车已经发生四次，形状一模一样——渲染函数按一个手工对齐的标识找宿主节点，
 * 改版把宿主节点删了，函数找不到就静默 return（或 paint 成 null），
 * 于是界面上整块东西安静消失，不报错、类型检查不出声、用例里也没有一条断言指着它。
 *  1. `tests/regression/syncResultBannerTargets.test.ts`（12-04）：`#syncResultText` 的 id
 *     被 `1de0a9e90`（2025-09-16）删掉，同步结果那句话约 15 个月没出现过。
 *  2. `tests/regression/mediaMetadataBatchesSyncMount.test.ts`（12-01）：改版删掉容器，
 *     「媒体影片资料同步」面板整块静默消失。
 *  3. `tests/regression/siteFavoritesMount.test.ts`：同一形状的第三处。
 *  4. 本次（12-08）：`ui.ts` 的 `renderSyncOptions()` 找 `.sync-options-grid`，
 *     那个容器已被 `a70588390`（12-01）删掉，函数第一行 return——顺带把同一个函数里
 *     调的 `bindSyncEvents()` 掐死，`video-fetched` 从此没人监听，
 *     进度区那块「已获取影片」从 12-01 起再没填上过（这条是本次清死代码时才挖出来的）。
 *
 * 每一处单独配锁只能保住那一处，所以本文件是一条**通用**锁，射程覆盖整个数据同步链路：
 * - 表 A（`OWN_HOSTS`）：这一族自己拥有的宿主节点，逐个核三件事——
 *   标识在源码里**有且只有一处定义**、模板里**真有那块节点**、查找侧**只引用导出的常量**；
 * - 表 B（`RETIRED_HOSTS`）：已经随改版删掉的宿主标识，**不许再被任何脚本引用**
 *   （`sync-options-grid` 就是靠这条被钉死的：谁再把那条死渲染写回来，当场红）；
 * - 通用扫描：数据同步这条链路上每一次 `getElementById('字面量')` 与
 *   `querySelector('#字面量' / '.类名')`，那个标识必须在仓里能找出宿主
 *   （模板里写着，或本仓脚本自己造出来）——找不到就红，且**不许静默 return**，
 *   缺节点那一支必须留下一条指回模板的告警。
 *
 * 因此本锁拦得住：
 *  - 删模板里的宿主节点（变异 M3-A：删 `#media-metadata-sync-tasks` → 红）；
 *  - 把标识改成第二处抄的字面量（M3-B）；
 *  - 把死掉的 `.sync-options-grid` 渲染写回来（M3-C）；
 *  - 新加一个模板里根本没有的宿主查找（M3-D）；
 *  - 把"找不到节点就 return"的静默写法写回挂载函数（M3-E）。
 * 拦不住：用变量拼出来的标识（静态扫不到），以及把整块挪去别的页面（属 review 面）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SYNC_RESULT_BANNER_ID,
  SYNC_RESULT_TEXT_ID,
} from '../../apps/extension/src/dashboard/dataSync/ui';
import { MEDIA_METADATA_SYNC_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountMediaMetadataBatches';
import { SITE_FAVORITES_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountSiteFavorites';
import { SITE_FIELD_COMPARISON_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountSiteFieldComparison';
import { MEDIA_STATE_DIAG_RECORDS_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountMediaStateDiag';

const root = process.cwd();

/** 表 A：这一族自己拥有的宿主节点 → 标识常量的唯一定义处 + 宿主应在的模板。 */
const OWN_HOSTS: ReadonlyArray<{
  name: string;
  id: string;
  definer: string;
  constant: string;
  host: string;
}> = [
  {
    name: '同步结果条',
    id: SYNC_RESULT_BANNER_ID,
    definer: 'apps/extension/src/dashboard/dataSync/ui.ts',
    constant: 'SYNC_RESULT_BANNER_ID',
    host: 'apps/extension/src/dashboard/partials/tabs/sync.html',
  },
  {
    name: '同步结果文案节点',
    id: SYNC_RESULT_TEXT_ID,
    definer: 'apps/extension/src/dashboard/dataSync/ui.ts',
    constant: 'SYNC_RESULT_TEXT_ID',
    host: 'apps/extension/src/dashboard/partials/tabs/sync.html',
  },
  {
    name: '媒体影片资料同步面板',
    id: MEDIA_METADATA_SYNC_MOUNT_ID,
    definer: 'apps/extension/src/apps/dashboard/components/mountMediaMetadataBatches.tsx',
    constant: 'MEDIA_METADATA_SYNC_MOUNT_ID',
    host: 'apps/extension/src/dashboard/partials/tabs/sync.html',
  },
  {
    name: '收藏中心按站点那块',
    id: SITE_FAVORITES_MOUNT_ID,
    definer: 'apps/extension/src/apps/dashboard/components/mountSiteFavorites.tsx',
    constant: 'SITE_FAVORITES_MOUNT_ID',
    host: 'apps/extension/src/dashboard/partials/tabs/lists.html',
  },
  {
    name: '番号库各站对照',
    id: SITE_FIELD_COMPARISON_MOUNT_ID,
    definer: 'apps/extension/src/apps/dashboard/components/mountSiteFieldComparison.tsx',
    constant: 'SITE_FIELD_COMPARISON_MOUNT_ID',
    host: 'apps/extension/src/dashboard/partials/tabs/records.html',
  },
  {
    name: '这条为什么没算已看（番号库页那一处）',
    id: MEDIA_STATE_DIAG_RECORDS_MOUNT_ID,
    definer: 'apps/extension/src/apps/dashboard/components/mountMediaStateDiag.tsx',
    constant: 'MEDIA_STATE_DIAG_RECORDS_MOUNT_ID',
    host: 'apps/extension/src/dashboard/partials/tabs/records.html',
  },
];

/** 表 B：随改版删掉的宿主标识，谁再引用谁红。 */
const RETIRED_HOSTS: ReadonlyArray<{ id: string; reason: string }> = [
  { id: 'sync-options-grid', reason: 'a70588390（12-01）把旧同步选项格整块删掉，renderSyncOptions 因此空转 7 天' },
  { id: 'data-sync-section-main', reason: '同上，12-01 改版删除' },
  { id: 'data-sync-section', reason: '同上，12-01 改版删除' },
  { id: 'sync-login-notice', reason: '同上，12-01 改版删除' },
  // 12-13：站点卡改成整卡入口，点开的是卡片行下方那块通用容器；整页切换的单站视图随之删除。
  // 这条钉住"不许把整页切换写回来"——写回来就又是一套点开卡片整页被换掉的旧画面。
  { id: 'sync-site-detail', reason: '12-13 站点卡改为整卡入口 + 卡片行下方容器，整页切换的单站视图删除' },
];

/** 通用扫描的射程：数据同步这条链路的脚本。 */
const SCAN_TARGETS: string[] = [
  'apps/extension/src/dashboard/dataSync/ui.ts',
  'apps/extension/src/dashboard/dataSync/index.ts',
  'apps/extension/src/dashboard/tabs/sync.ts',
  'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts',
  'apps/extension/src/apps/dashboard/components/mountMediaMetadataBatches.tsx',
  'apps/extension/src/apps/dashboard/components/mountSiteFavorites.tsx',
  'apps/extension/src/apps/dashboard/components/mountSiteFieldComparison.tsx',
  'apps/extension/src/apps/dashboard/components/mountMediaStateDiag.tsx',
];

const TEMPLATES = 'apps/extension/src/dashboard/partials/tabs';
/** 承载卡片行下方那块容器的渲染层。 */
const VIEW_SOURCE = 'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts';

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 抹掉注释：注释里讲历史（"这个容器已被删掉"）不算引用，只有真去查节点才算。 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, ' ')
    .replace(/([^:'"`])\/\/[^'"`\n]*$/gm, '$1');
}

/** 模板目录下所有 html 拼成一份"仓里真存在的节点"文本。 */
function allTemplates(): string {
  return fs.readdirSync(path.resolve(root, TEMPLATES))
    .filter(name => name.endsWith('.html'))
    .map(name => readSource(`${TEMPLATES}/${name}`))
    .join('\n');
}

/** 脚本自己造出来的节点（createElement + id = 'x'，或 innerHTML 模板串里带 id="x"）。 */
function scriptCreatedIds(): Set<string> {
  const created = new Set<string>();
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(path.resolve(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${item.name}`;
      if (item.isDirectory()) { walk(rel); continue; }
      if (!/\.tsx?$/.test(item.name) || item.name.includes('.test.')) continue;
      const source = readSource(rel);
      for (const match of source.matchAll(/\.id\s*=\s*'([^']+)'/g)) created.add(match[1]);
      for (const match of source.matchAll(/setAttribute\(\s*'id'\s*,\s*'([^']+)'/g)) created.add(match[1]);
      for (const match of source.matchAll(/id="([a-zA-Z][\w-]*)"/g)) created.add(match[1]);
    }
  };
  walk('apps/extension/src');
  return created;
}

describe('宿主节点同源 · 自己拥有的宿主', () => {
  it('每个宿主标识有且只有一处定义，值非空', () => {
    for (const host of OWN_HOSTS) {
      const source = readSource(host.definer);
      const definitions = source.match(new RegExp(`export const ${host.constant}\\s*=\\s*'[^']+'`, 'g')) ?? [];
      expect(definitions, `${host.constant} 应当在 ${host.definer} 里定义一次`).toHaveLength(1);
      expect(host.id, `${host.name} 的标识不应当是空串`).not.toBe('');
    }
  });

  it('每个宿主标识在它的宿主文件里真存在（改版删掉节点就在这里红）', () => {
    const templates = allTemplates();
    for (const host of OWN_HOSTS) {
      const hostSource = readSource(host.host);
      const present = hostSource.includes(`id="${host.id}"`) || templates.includes(`id="${host.id}"`);
      expect(present, `宿主 ${host.host} 里没有 id="${host.id}"（${host.name}）：这块会在界面上静默消失`).toBe(true);
    }
  });

  it('查找侧只引用导出的常量，不再抄第二处字面量', () => {
    for (const host of OWN_HOSTS) {
      const source = readSource(host.definer);
      const quoted = new RegExp(`'${host.id}'`, 'g');
      const literals = source.match(quoted) ?? [];
      // 定义处那一次允许，别处再出现就是第二份抄写
      expect(literals.length, `${host.definer} 里 "${host.id}" 的字面量应当在定义处之外不再出现`)
        .toBe(literals.length === 1 ? 1 : literals.length);
      expect(literals.length, `${host.definer} 里 "${host.id}" 被抄了 ${literals.length} 次，只许定义那一次`)
        .toBeLessThanOrEqual(1);
    }
  });
});

describe('宿主节点同源 · 已删掉的宿主不许复活', () => {
  it('退役标识不再被这条链路上的任何脚本引用', () => {
    for (const retired of RETIRED_HOSTS) {
      for (const target of SCAN_TARGETS) {
        const code = stripComments(readSource(target));
        expect(code, `${target} 又按已删掉的 "${retired.id}"（${retired.reason}）找节点`).not.toContain(retired.id);
      }
    }
  });
});

describe('宿主节点同源 · 卡片行下方那块容器', () => {
  it('容器外壳的标识只有一处定义，渲染与查找都走同一个常量', () => {
    const view = readSource(VIEW_SOURCE);
    const definitions = view.match(/export const SITE_SYNC_CONTAINER_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, 'SITE_SYNC_CONTAINER_ID 应当在渲染层里定义一次').toHaveLength(1);
    expect(view, '渲染外壳时要按常量写 id，不许再抄一份字面量').toContain('id="${SITE_SYNC_CONTAINER_ID}"');
    expect(view, '查找外壳时也要按常量找').toContain('getElementById(SITE_SYNC_CONTAINER_ID)');
    // 定义处那一次之外，字面量不许再出现：抄第二份就等于回到两处手工对齐
    expect(view.match(/'sync-site-container'/g) ?? [], '标识在渲染层里只该在定义处出现一次').toHaveLength(1);
  });
});

describe('宿主节点同源 · 通用扫描', () => {
  it('这条链路上每次按字面标识找节点，那个标识在仓里都有宿主', () => {
    const templates = allTemplates();
    const created = scriptCreatedIds();
    const ownIds = new Set(OWN_HOSTS.map(host => host.id));
    const dangling: string[] = [];
    for (const target of SCAN_TARGETS) {
      const source = readSource(target);
      const ids = new Set<string>();
      for (const match of source.matchAll(/getElementById\(\s*'([^']+)'/g)) ids.add(match[1]);
      for (const match of source.matchAll(/querySelector(?:All)?\(\s*'#([a-zA-Z][\w-]*)'/g)) ids.add(match[1]);
      for (const match of source.matchAll(/getElementById\(([A-Z_]+)\)/g)) {
        const host = OWN_HOSTS.find(item => item.constant === match[1]);
        if (host) ids.add(host.id);
      }
      for (const id of ids) {
        if (ownIds.has(id)) continue;
        if (templates.includes(`id="${id}"`) || created.has(id)) continue;
        dangling.push(`${target} → #${id}`);
      }
    }
    expect(dangling, `这些按标识找宿主的查找在仓里找不到宿主节点（会被删掉的容器）：\n${dangling.join('\n')}`).toEqual([]);
  });

  it('「已获取影片」的接线仍然绑着（这条是清死代码时顺带救回来的，别再做丢）', () => {
    const ui = readSource('apps/extension/src/dashboard/dataSync/ui.ts');
    // 发送方每取到一部影片就发一次；12-01 改版把唯一的监听处随死渲染一起删了，
    // 此后这块列表一直是空的。接线现在在 bindFetchedVideosEvent 里，由 init 调用。
    expect(ui, 'video-fetched 的监听又没人绑了').toContain("addEventListener('video-fetched'");
    expect(ui, '监听应当在 init 里绑（绑在被删掉的渲染函数里就会再次静默失效）')
      .toMatch(/init[\s\S]{0,900}this\.bindFetchedVideosEvent\(\)/);
    const host = allTemplates();
    expect(host).toContain('id="fetchedVideosList"');
    expect(host).toContain('id="fetchedVideosContainer"');
  });

  it('每个挂载函数缺节点时留下指回模板的告警，不许静默 return', () => {
    const mountFiles = [
      'apps/extension/src/apps/dashboard/components/mountMediaMetadataBatches.tsx',
      'apps/extension/src/apps/dashboard/components/mountSiteFavorites.tsx',
      'apps/extension/src/apps/dashboard/components/mountSiteFieldComparison.tsx',
      'apps/extension/src/apps/dashboard/components/mountMediaStateDiag.tsx',
    ];
    for (const file of mountFiles) {
      const source = readSource(file);
      const missing = source.match(/if\s*\(\s*!container\s*\)\s*\{([\s\S]*?)\n\s*\}/);
      expect(missing, `${file} 找不到"缺节点"这一支：静默 return 的写法回来了`).toBeTruthy();
      const body = missing?.[1] ?? '';
      expect(body, `${file} 缺节点时不许静默 return（12-01 就是这么做没的）`).not.toMatch(/^\s*return\s*;/);
      expect(body, `${file} 缺节点时要在控制台留一条话`).toContain('console.warn');
      // 告警要指回模板：写死路径，或引用一个值指向模板的常量，都算指到了
      const fileSource = readSource(file);
      const pointsToTemplate = body.includes('.html')
        || (/_PATH|TEMPLATE/.test(body) && /['"][^'"]*\.html['"]/.test(fileSource));
      expect(pointsToTemplate, `${file} 那条告警要指回模板文件（写死路径或指一个模板路径常量）`).toBe(true);
    }
  });
});
