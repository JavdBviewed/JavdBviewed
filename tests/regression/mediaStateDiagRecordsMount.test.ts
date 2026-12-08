/**
 * @file mediaStateDiagRecordsMount.test.ts
 * @description 番号库页那块取证入口的挂载锁：节点与查找键同源、两处画的是同一个组件、判定与文案没有第二份
 * @module tests/regression
 *
 * 立约原因（12-08）：用户发现"这条没算成已看"的时刻，是在**番号库**看见那枚牌子的那一刻；
 * 12-08 把入口落在媒体库页（提交 11e819e4d），于是用户在起疑的那一页问不出来，要先换一页再填一遍番号。
 * 补这一处的前提是**两处同源**：判定、九环人话表、拼装、节点标识各只许有一处出处，
 * 否则两页给用户的解释会各自漂移——那正是这次要消灭的东西。
 * 同时这一族已经翻车四次（渲染函数与宿主节点分家 → 整块静默消失、类型检查不出声）：
 * 判例见 `syncResultBannerTargets.test.ts`、`mediaMetadataBatchesSyncMount.test.ts`、
 * `siteFavoritesMount.test.ts`、`siteFieldComparisonMount.test.ts`。新落点不能少这种锁。
 *
 * 本文件锁六件事，逐条写清拦得住什么：
 * 1. 挂载标识有且只有一处定义，且不是空串（拦：两处各写一个 id）；
 * 2. 番号库模板里存在那块节点，id 与查找键逐字同源，各出现一次（拦：改版删节点、改名）；
 * 3. 挂载侧只按导出的标识找节点，且缺节点时在控制台留一条指回模板的告警（拦：改回静默 return）；
 * 4. 番号库页确实挂它、切走收起它、释放拆掉它（拦：接线被删——变异 M4-A 验的就是这一条）；
 * 5. 两处画的是**同一个组件**：本挂载文件只 import 现成的 `MediaStateDiagPanel`，
 *    界面侧三个文件之外不出现第二份面板、第二份九环表、第二份判定函数（拦：复制粘贴出一份新的）；
 * 6. 这一侧零新增通道：不发消息、不读存储键、不碰 chrome.storage、不排定时器
 *    （拦：为了"顺手"在挂载层另开一条取数路径）。
 *
 * 判定是源码文本级的，因此拦得住：删挂载调用、删模板节点、改 id、把查找键改成抄来的字面量、
 * 把缺节点分支改回静默 return、把面板整块复制一份到番号库侧这六类真实翻车写法；
 * 拦不住把这块挪去第三个页面（本锁只认 records 这一页的模板与接线）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEDIA_STATE_DIAG_RECORDS_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountMediaStateDiag';
import { MEDIA_STATE_DIAG_PANEL_ID } from '../../apps/extension/src/apps/dashboard/pages/media/mediaStateDiagReadout';
import { DIAG_RING_NAMES } from '../../apps/extension/src/apps/dashboard/pages/media/mediaStateDiagWords';

const root = process.cwd();
/** 番号库页模板：这块的宿主节点写在这里。 */
const RECORDS_TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/records.html';
/** 挂载侧源码：查找键的唯一出处。 */
const MOUNT_SOURCE = 'apps/extension/src/apps/dashboard/components/mountMediaStateDiag.tsx';
/** 番号库页的接线：负责进页面挂载、切走收起、释放拆除。 */
const RECORDS_ENTRY = 'apps/extension/src/dashboard/tabs/records.ts';
/** 判定与文案的唯一出处（三处都只许有一份）。 */
const READOUT_SOURCE = 'apps/extension/src/apps/dashboard/pages/media/mediaStateDiagReadout.ts';
const WORDS_SOURCE = 'apps/extension/src/apps/dashboard/pages/media/mediaStateDiagWords.ts';
const PANEL_SOURCE = 'apps/extension/src/apps/dashboard/pages/media/MediaStateDiagPanel.tsx';
const KERNEL_SOURCE = 'apps/extension/src/dashboard/mediaStateDiagEntry.ts';
/** 会被扫到"抄了第二份"的文件范围：挂载层 + 番号库页接线。 */
const COPY_SCAN_FILES = [MOUNT_SOURCE, RECORDS_ENTRY];
/** 判定实现：出现在挂载层就说明判定被抄了第二份。 */
const JUDGMENT_SYMBOLS = [
  'computeWatchState',
  'findLibraryMatches',
  'projectWatchedKeys',
  'buildMediaStateHitMap',
  'matchesWatchedCode',
  'normalizeMediaStateOverrides',
  'hasWatchedEvidence',
];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('番号库页取证入口 · 节点与查找键同源', () => {
  it('挂载标识有且只有一处定义，且不是空串', () => {
    const mount = readSource(MOUNT_SOURCE);
    const definitions = mount.match(/MEDIA_STATE_DIAG_RECORDS_MOUNT_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, '标识应当在挂载模块里定义一次').toHaveLength(1);
    expect(MEDIA_STATE_DIAG_RECORDS_MOUNT_ID, '标识应当是非空字符串').not.toBe('');
    expect(MEDIA_STATE_DIAG_RECORDS_MOUNT_ID).not.toBe(MEDIA_STATE_DIAG_PANEL_ID);
  });

  it('番号库模板里存在那块节点，且 id 与查找键逐字同源', () => {
    const template = readSource(RECORDS_TEMPLATE);
    const matches = template.match(new RegExp(`id="${MEDIA_STATE_DIAG_RECORDS_MOUNT_ID}"`, 'g')) ?? [];
    expect(matches, `模板 ${RECORDS_TEMPLATE} 里缺少 id 为 "${MEDIA_STATE_DIAG_RECORDS_MOUNT_ID}" 的节点，这块不会出现`)
      .toHaveLength(1);
  });

  it('模板给的是空挂载点：标题与说明住在组件里，不许在两处各写一遍', () => {
    const template = readSource(RECORDS_TEMPLATE);
    // 节点本体必须是空的（内容全由 React 画），否则同一段话会有模板与组件两份
    const node = template.match(new RegExp(`<div id="${MEDIA_STATE_DIAG_RECORDS_MOUNT_ID}">([\s\S]{0,200}?)</div>`));
    expect(node, '挂载节点应当是空 div').toBeTruthy();
    expect((node?.[1] ?? '').trim(), '挂载节点里不许预写内容').toBe('');
    // 抹掉注释后，模板里不许再出现这块的标题文案（注释讲历史是允许的）
    const codeOnly = template.replace(/<!--[\s\S]*?-->/g, ' ');
    expect(codeOnly, '标题与说明只在组件里有一份').not.toContain('这条为什么没算已看');
  });

  it('挂载侧只按导出的标识找节点，缺节点留一条指回模板的告警', () => {
    const mount = readSource(MOUNT_SOURCE);
    expect(mount, '查找键必须用导出的常量，不许抄字面量')
      .toContain('getElementById(MEDIA_STATE_DIAG_RECORDS_MOUNT_ID)');
    expect(mount).not.toContain(`getElementById('${MEDIA_STATE_DIAG_RECORDS_MOUNT_ID}')`);
    const missing = mount.match(/if\s*\(\s*!container\s*\)\s*\{([\s\S]*?)\n\s*\}/);
    expect(missing, '找不到"节点缺失"这一支：静默 return 的写法回来了').toBeTruthy();
    expect(missing?.[1]).toContain('console.warn');
    expect(missing?.[1], '告警要指回模板文件（可以是常量，但值必须指向 records 模板）')
      .toContain('RECORDS_TEMPLATE_PATH');
    expect(mount, '指回模板的那个常量必须真指向 records 模板').toMatch(
      /RECORDS_TEMPLATE_PATH\s*=\s*'apps\/extension\/src\/dashboard\/partials\/tabs\/records\.html'/,
    );
  });
});

describe('番号库页取证入口 · 接线齐全', () => {
  it('进页面挂载、切回再挂载、切走收起、释放拆掉，四个钩子都在', () => {
    const entry = readSource(RECORDS_ENTRY);
    expect(entry).toContain('mountMediaStateDiag();');
    expect(entry, '切走不收起就会在后台留一条随时可点的取证入口').toContain('hideMediaStateDiag();');
    expect(entry, '释放不拆就会把 React root 挂在已废弃的页面上').toContain('unmountMediaStateDiag();');
    expect(entry).toContain("from '../../apps/dashboard/components/mountMediaStateDiag'");
    const mounts = entry.match(/\bmountMediaStateDiag\(\);/g) ?? [];
    expect(mounts.length, '挂载应当在进入(onActive)与切回(onRestore)两处各一次').toBe(2);
  });

  it('同一时刻只可能有一块面板在 DOM 里：挂载层受"在不在眼前"控制', () => {
    const mount = readSource(MOUNT_SOURCE);
    expect(mount, 'paint 必须按 visible 决定画不画，否则两页会同时留两份同名节点')
      .toContain('root.render(visible ? createElement(MediaStateDiagPanel) : null)');
    const panel = readSource(PANEL_SOURCE);
    expect(panel, '媒体库页那一块也必须能被收起，两页才不会撞节点标识').toContain('if (!isActive) return null;');
  });
});

describe('番号库页取证入口 · 两处同源，不许有第二份', () => {
  it('挂载层只 import 现成面板，不在别处再定义一个面板', () => {
    const mount = readSource(MOUNT_SOURCE);
    expect(mount).toContain("import { MediaStateDiagPanel } from '../pages/media/MediaStateDiagPanel'");
    expect(mount, '挂载层不许自己再画一个面板组件').not.toMatch(/function MediaStateDiagPanel|const MediaStateDiagPanel/);
    // 全仓 `MediaStateDiagPanel` 的定义只许有一处
    const definers: string[] = [];
    const walk = (dir: string): void => {
      for (const item of fs.readdirSync(path.resolve(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${item.name}`;
        if (item.isDirectory()) { walk(rel); continue; }
        if (!/\.tsx$/.test(item.name) || item.name.includes('.test.')) continue;
        if (/export function MediaStateDiagPanel|export const MediaStateDiagPanel/.test(readSource(rel))) definers.push(rel);
      }
    };
    walk('apps/extension/src');
    expect(definers, '面板被定义了第二份').toEqual([PANEL_SOURCE]);
  });

  it('挂载层与番号库页接线里不出现判定实现、九环表、文案表的抄写', () => {
    for (const file of COPY_SCAN_FILES) {
      const source = readSource(file);
      for (const symbol of JUDGMENT_SYMBOLS) {
        expect(source, `${file} 里出现判定实现 ${symbol}()：判定被抄了第二份`).not.toContain(`${symbol}(`);
      }
      for (const token of ['DIAG_RING_NAMES', 'DIAG_RING_NEXT_STEPS', 'BANNED_DIAG_WORDS', 'buildMediaStateDiagReadout']) {
        expect(source, `${file} 里引用了 ${token}：同一份表/拼装应当在面板那一侧，不在挂载层`)
          .not.toContain(token);
      }
    }
    // 表本身仍然只有一处出处
    expect(DIAG_RING_NAMES.length).toBeGreaterThan(0);
    for (const [file, marker] of [[WORDS_SOURCE, 'export const DIAG_RING_NAMES'], [READOUT_SOURCE, 'export function buildMediaStateDiagReadout']] as const) {
      const source = readSource(file);
      expect(source, `${marker} 的出处应当还在 ${file}`).toContain(marker);
    }
  });

  it('判定仍然只从取证内核取，内核没被搬进界面', () => {
    const kernel = readSource(KERNEL_SOURCE);
    expect(kernel).toMatch(/export function runMediaStateDiag|export async function runMediaStateDiag/);
    expect(kernel).toContain('__JAVDB_MEDIA_STATE_DIAG__');
    const panel = readSource(PANEL_SOURCE);
    expect(panel, '面板要调现成取证内核，不许自带判定').toContain('runMediaStateDiag');
  });
});

describe('番号库页取证入口 · 这一侧零新增通道', () => {
  it('挂载层不发消息、不读存储、不碰 chrome.storage、不排定时器', () => {
    const mount = readSource(MOUNT_SOURCE);
    expect(mount, '这条链只读取证内核，挂载层不许自己发消息').not.toContain('sendMessage');
    expect(mount).not.toContain('STORAGE_KEYS');
    expect(mount).not.toContain('chrome.storage');
    expect(mount).not.toMatch(/setInterval\s*\(/);
    expect(mount).not.toMatch(/setTimeout\s*\(/);
    expect(mount).not.toMatch(/type:\s*'[A-Z0-9_]+:/);
  });

  it('番号库页接线这一侧没有为这块新增任何取数通道（只调挂载函数的三个导出）', () => {
    const entry = readSource(RECORDS_ENTRY);
    // 这次为这块加的行只许是 import 与三个生命周期调用，不许顺手加消息或存储读写
    const diagLines = entry.split('\n').filter(line => /MediaStateDiag/.test(line));
    expect(diagLines.length, '挂载层在接线里的行数应当就是 import 块 + 四个调用').toBeLessThanOrEqual(10);
    for (const line of diagLines) {
      expect(line).not.toMatch(/sendMessage|STORAGE_KEYS|chrome\.storage|setInterval/);
    }
  });
});
