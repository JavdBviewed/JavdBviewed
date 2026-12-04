/**
 * @file syncResultBannerTargets.test.ts
 * @description 同步结果条的同源锁：结果条与文案节点都要在同步页模板里真存在，缺一就不许整条一声不吭
 * @module tests/regression
 *
 * 立约原因（12-04 复核，这条已经躺了约 15 个月）：
 * `showSyncResult()` 一直写成「`#syncResult` 与 `#syncResultText` 两个节点都要在，否则什么都不做」，
 * 而 `1de0a9e90`（2025-09-16，加 115 任务那块）顺手把模板里那个 `<span id="syncResultText">` 的 id 删掉了，
 * 从此这个条件恒假：同步成功、失败、同步了多少条，这句话在页面上从来没有出现过，
 * 也不报错、类型检查也不出声——和 12-01 那次「模板删节点、挂载侧照旧找节点」是同一形状的翻车
 * （判例见 `tests/regression/mediaMetadataBatchesSyncMount.test.ts`）。
 * 修法是让这一条不再要求一个模板里不存在的节点：标识只许一处定义、模板与查找键同源，
 * 条子在就把话说出来，文案节点缺了就当场补一个。
 *
 * 本文件锁六件事：
 * 1. 两个标识各只有一处定义，值非空；
 * 2. 同步页模板里两个节点都在，各出现一次，且 id 与查找键同源；
 * 3. 文案节点在结果条内部——放到条子外面去，图标与那句结果就不在一块了；
 * 4. 查找侧只许引用导出的常量，不许再抄字面量（抄了就回到两处手工对齐）；
 * 5. 显示侧不再要求「两个节点都要在」：条子缺失必须留一条指回模板的告警，
 *    文案节点缺失必须就地补一个，两边都不许回到静默；
 * 6. 同族悬空引用扫描：数据同步这条链路上每一次按字面 id 找节点，那个 id 都必须在仓里有出处
 *    （模板里写着，或脚本自己造出来）——`data-sync-section-main` / `data-sync-section` /
 *    `sync-login-notice` 这三个就是这样被 12-01 改版删掉、留下 `checkUserLoginStatus()` 恒假的，
 *    本锁顺带把它们钉成「不许再被引用」。
 *
 * 判定是**源码文本级**的，不解析 DOM 也不做类型分析，因此：
 * - 拦得住删节点、改 id、把文案节点挪出条子、把查找键改回字面量、把「缺一即静默」写回来、
 *   以及再新增一个模板里根本没有的 id 这六类真实翻车写法；
 * - 拦不住用变量拼出来的 id（静态扫不到），也拦不住把结果条整块挪去别的页面——那属 review 面。
 *
 * MUTATION NOTES（12-04 变异验证读数，改动都是临时植入 → 本文件红 → 当场还原）：
 * - M1 把模板里那行 `<span id="syncResultText">` 的 id 去掉（= 2025-09-16 那次翻车）→ **3 条红**
 *   （模板缺文案节点 / 文案节点不在条子里 / 标识第二处抄写），`Tests 1 failed | 9 passed (12)` 之外
 *   实际读数 `Tests  3 failed | 9 passed (12)`。
 * - M2 把模板里整块结果条删掉 → **4 条红**（结果条缺 / 文案节点缺 / 不在条子里 / 标识抄写）。
 * - M3 把文案节点挪到结果条外面 → **1 条红**（`文案节点在结果条里面，不在条子外面`）。
 * - M4 查找侧改回 `getElementById('syncResult')` 字面量 → **1 条红**（`查找键只引用导出的常量，不再抄一份字面量`）。
 * - M5 把缺条子那行的告警删掉，恢复成静默 return → **1 条红**（`结果条缺失时留下一条指回模板的告警`）。
 * - M6 把一个模板里不存在的 id 查找写回 `reset()`（`getElementById('sync-login-notice')`）→ **2 条红**
 *   （`这条链路上每个按字面 id 找节点的地方，那个 id 都在仓里有出处` / `12-01 改版删掉的三个标识已经不再被引用`）。
 * - M7 把显示侧退回「两个节点都要在，否则整块静默」那个写法 → **1 条红**
 *   （`不再写成「两个节点都要在，否则整块静默」`；读数 `Tests  1 failed | 11 passed (12)`）。
 * - 七次植入之后还原重跑：`Tests  12 passed (12)`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SYNC_RESULT_BANNER_ID,
  SYNC_RESULT_TEXT_ID,
} from '../../apps/extension/src/dashboard/dataSync/ui';

const root = process.cwd();

/** 同步页模板：结果条要落在这里。 */
const SYNC_TEMPLATE = 'apps/extension/src/dashboard/partials/tabs/sync.html';
/** 显示侧源码：两个标识的唯一出处。 */
const UI_SOURCE = 'apps/extension/src/dashboard/dataSync/ui.ts';
/** 同族悬空引用扫描的射程：数据同步这条链路上的脚本。 */
const SCAN_DIRS = ['apps/extension/src/dashboard/dataSync', 'apps/extension/src/dashboard/tabs/sync.ts'];
/** 12-01 改版删掉、脚本还照着找的三个 id：已按死代码清掉，不许复活。 */
const RETIRED_IDS = ['data-sync-section-main', 'data-sync-section', 'sync-login-notice'];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

function walkFiles(dir: string, collected: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(absolute, collected);
      continue;
    }
    collected.push(absolute);
  }
  return collected;
}

/** 扫描射程内的脚本文件：用例文件不参与（它们本来就允许提到各种标识）。 */
function scanTargets(): string[] {
  const files: string[] = [];
  for (const target of SCAN_DIRS) {
    const absolute = path.resolve(root, target);
    const stat = fs.statSync(absolute);
    if (stat.isDirectory()) {
      files.push(...walkFiles(absolute).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')));
      continue;
    }
    files.push(absolute);
  }
  return files;
}

/** 全仓可当"出处"用的源文件：模板给静态节点，脚本给自己造出来的节点。 */
function definitionSources(): string[] {
  return walkFiles(path.resolve(root, 'apps/extension/src'))
    .filter(f => /\.(ts|tsx|html)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f))
    .map(f => path.relative(root, f).replace(/\\/g, '/'));
}

/** 某个 id 在仓里有没有真出处：模板/脚本写了 id="…"，或脚本自己 .id = '…'。 */
function definitionFilesFor(id: string, definitions: string[]): string[] {
  const attr = `id="${id}"`;
  const assigned = [`id = '${id}'`, `id = "${id}"`];
  const hits: string[] = [];
  for (const relative of definitions) {
    const source = fs.readFileSync(path.resolve(root, relative), 'utf8');
    if (source.includes(attr) || assigned.some(marker => source.includes(marker))) {
      hits.push(relative);
    }
  }
  return hits;
}

/** 模板里结果条那一段：从条子那一行起，到它闭合的 </div> 为止。 */
function bannerBlock(template: string): string | undefined {
  const start = template.indexOf(`id="${SYNC_RESULT_BANNER_ID}"`);
  if (start < 0) return undefined;
  const end = template.indexOf('</div>', start);
  return template.slice(start, end < 0 ? template.length : end);
}

describe('同步结果 · 两个标识只有一处定义', () => {
  it('标识常量各定义一次，且都不是空串', () => {
    const source = readSource(UI_SOURCE);
    for (const name of ['SYNC_RESULT_BANNER_ID', 'SYNC_RESULT_TEXT_ID']) {
      const definitions = source.match(new RegExp(`export const ${name}\\s*=\\s*'[^']+'`, 'g')) ?? [];
      expect(definitions, `${name} 应当在显示侧模块里定义一次`).toHaveLength(1);
    }
    expect(SYNC_RESULT_BANNER_ID, '结果条标识应当是非空字符串').not.toBe('');
    expect(SYNC_RESULT_TEXT_ID, '文案节点标识应当是非空字符串').not.toBe('');
    expect(SYNC_RESULT_TEXT_ID, '两个标识不许撞成同一个').not.toBe(SYNC_RESULT_BANNER_ID);
  });
});

describe('同步结果 · 模板里的节点与查找键同源', () => {
  it('同步页模板里存在结果条，且 id 与查找键同源', () => {
    const template = readSource(SYNC_TEMPLATE);
    const matches = template.match(new RegExp(`id="${SYNC_RESULT_BANNER_ID}"`, 'g')) ?? [];
    expect(matches, `同步页模板 ${SYNC_TEMPLATE} 里缺少 id 为 "${SYNC_RESULT_BANNER_ID}" 的节点，同步结果没有地方显示`)
      .toHaveLength(1);
  });

  it('同步页模板里存在文案节点，且 id 与查找键同源', () => {
    const template = readSource(SYNC_TEMPLATE);
    const matches = template.match(new RegExp(`id="${SYNC_RESULT_TEXT_ID}"`, 'g')) ?? [];
    expect(matches, `同步页模板 ${SYNC_TEMPLATE} 里缺少 id 为 "${SYNC_RESULT_TEXT_ID}" 的节点，那句结果没有地方写`)
      .toHaveLength(1);
  });

  it('文案节点在结果条里面，不在条子外面', () => {
    const block = bannerBlock(readSource(SYNC_TEMPLATE));
    expect(block, `模板里找不到 "${SYNC_RESULT_BANNER_ID}" 那一块`).toBeDefined();
    expect(block, `文案节点 "${SYNC_RESULT_TEXT_ID}" 必须在结果条内部，否则图标和那句结果会分家`)
      .toContain(`id="${SYNC_RESULT_TEXT_ID}"`);
  });

  it('两个标识在源码里不被第二处抄写', () => {
    const allowed = [SYNC_TEMPLATE, UI_SOURCE];
    for (const id of [SYNC_RESULT_BANNER_ID, SYNC_RESULT_TEXT_ID]) {
      const quoted = new RegExp(`['"\`]${id}['"\`]|id="${id}"`);
      const hits = definitionSources().filter(relative => {
        const source = fs.readFileSync(path.resolve(root, relative), 'utf8');
        return quoted.test(source);
      }).sort();
      expect(hits, `"${id}" 只应当出现在同步页模板与显示侧模块里`).toEqual(allowed.slice().sort());
    }
  });
});

describe('同步结果 · 显示侧不再要求一个模板里不存在的节点', () => {
  it('查找键只引用导出的常量，不再抄一份字面量', () => {
    const source = readSource(UI_SOURCE);
    expect(source, '结果条应当按照 SYNC_RESULT_BANNER_ID 找节点')
      .toContain('document.getElementById(SYNC_RESULT_BANNER_ID)');
    expect(source, '文案节点应当按照 SYNC_RESULT_TEXT_ID 找节点')
      .toContain('document.getElementById(SYNC_RESULT_TEXT_ID)');
    expect(source, '结果条与文案节点的查找处不应再出现写死的 id 字面量')
      .not.toMatch(new RegExp(`getElementById\\(\\s*['"\`](${SYNC_RESULT_BANNER_ID}|${SYNC_RESULT_TEXT_ID})['"\`]`));
  });

  it('不再写成「两个节点都要在，否则整块静默」', () => {
    const source = readSource(UI_SOURCE);
    expect(source, '条件恒假会让这条从 2025-09-16 起一次都没显示过，不许写回来')
      .not.toMatch(/if\s*\(\s*resultElement\s*&&\s*resultText\s*\)/);
  });

  it('结果条缺失时留下一条指回模板的告警', () => {
    const source = readSource(UI_SOURCE);
    const missingBranch = source.match(/if \(!resultElement\) \{([\s\S]*?)\n        \}/);
    expect(missingBranch, '结果条缺失的分支必须存在（不许回到静默什么都不做）').not.toBeNull();
    const body = missingBranch?.[1] ?? '';
    expect(body, '结果条缺失时应当在控制台留一条告警').toContain('console.warn');
    expect(body, '告警要指回缺失的标识，便于定位').toContain('SYNC_RESULT_BANNER_ID');
    expect(body, '告警要指回模板文件，便于定位').toContain('SYNC_RESULT_TEMPLATE_PATH');
    expect(body, '告警之后要停在这里，不继续往别处写').toContain('return');
  });

  it('文案节点缺失时就地补一个，不再让整条结果跟着消失', () => {
    const source = readSource(UI_SOURCE);
    const ensure = source.match(/private ensureSyncResultText\([\s\S]*?\n    \}/);
    expect(ensure, '必须保留"文案节点缺失就补一个"这一段').not.toBeNull();
    const body = ensure?.[0] ?? '';
    expect(body, '先按标识找现成的文案节点').toContain('document.getElementById(SYNC_RESULT_TEXT_ID)');
    expect(body, '找不到要就地造一个，并把标识带上').toContain('created.id = SYNC_RESULT_TEXT_ID');
    expect(body, '补节点要落在结果条里面').toContain('resultElement.insertBefore');
    expect(body, '补节点这件事要在控制台留一行，别让它变成新的暗病').toContain('console.warn');
  });

  it('成功与失败两条调用都还在，结果才有人送进这条', () => {
    const source = readSource(UI_SOURCE);
    const showError = source.slice(source.indexOf('public showError'), source.indexOf('public showSuccess'));
    expect(showError, '失败要仍然送进结果条').toContain('this.showSyncResult({');
    expect(showError, '失败要如实带上 success: false').toContain('success: false');
    expect(showError, '失败要仍然发一条消息让这一页重取数').toContain("emit('data-sync-error'");
    const showSuccess = source.slice(source.indexOf('public showSuccess'));
    expect(showSuccess, '成功要仍然送进结果条').toContain('this.showSyncResult({');
    expect(showSuccess, '成功要如实带上 success: true').toContain('success: true');
    expect(showSuccess, '成功要仍然发一条消息让这一页重取数').toContain("emit('data-sync-completed'");
  });
});

describe('同步结果 · 同族悬空引用扫描', () => {
  it('这条链路上每个按字面 id 找节点的地方，那个 id 都在仓里有出处', () => {
    const definitions = definitionSources();
    const dangling: string[] = [];
    for (const file of scanTargets()) {
      const source = fs.readFileSync(file, 'utf8');
      const relative = path.relative(root, file).replace(/\\/g, '/');
      for (const match of source.matchAll(/getElementById\(\s*['"]([^'"]+)['"]/g)) {
        const id = match[1];
        const line = source.slice(0, match.index ?? 0).split('\n').length;
        if (definitionFilesFor(id, definitions).length === 0) {
          dangling.push(`${relative}:${line} 找的是 "${id}"，但没有任何模板或脚本提供这个节点`);
        }
      }
    }
    expect(dangling, '以下节点查找是悬空的：改版删了模板节点、脚本照旧去找，界面就静默少一块\n'
      + dangling.join('\n')).toEqual([]);
  });

  it('12-01 改版删掉的三个标识已经不再被引用', () => {
    const sources = walkFiles(path.resolve(root, 'apps/extension/src'))
      .filter(f => /\.(ts|tsx|html)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f));
    const hits: string[] = [];
    for (const file of sources) {
      const source = fs.readFileSync(file, 'utf8');
      for (const id of RETIRED_IDS) {
        if (new RegExp(`getElementById\\(\\s*['"\`]${id}`).test(source) || source.includes(`id="${id}"`)) {
          hits.push(`${path.relative(root, file).replace(/\\/g, '/')} -> ${id}`);
        }
      }
    }
    // 这一页 12-01 起按站点画卡，每站能不能取数由这一站自己的登录态决定，
    // 不再按账号登录与否整块隐藏同步区（见 dashboard/tabs/sync.ts 的说明）。
    expect(hits, '这三处已被 12-01 改版取代，谁要复活得先把界面口径一起改回来').toEqual([]);
  });
});
