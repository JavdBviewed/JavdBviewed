/**
 * @file listQuickActionGateSingleSource.test.ts
 * @description 列表卡快捷按钮门控的防再抄锁：主/子开关的关系只能写在 shared/utils/listEnhancementGates.ts 一处
 * @module tests/regression
 *
 * 立约原因（12-04 缺陷）：关掉「列表增强」主开关后，JavDB 列表页仍长出状态快捷按钮。
 * 根因不是哪一侧写错，是同一个开关在两条路径上被各写了一份判定：
 * 遗留列表 `statusQuickActions.ts` 只读子开关，跨站卡片 `movieStatusCards.ts` 读的是主开关。
 * 口径指回 .trellis/tasks/10-24-site-multisite-design/research/2026-11-18-basic-enhance-parity.md:35-37
 * （子开关随主开关压制）与 :39（门控单一入口、禁止各处直读字段），实现范式同 basicParityGates.ts:29-32。
 *
 * 本文件锁三件事：
 * 1. 执行点不许再直读这两个子开关字段，只能 import 门槛模块（谁再写一份 `主 && 子` 就红）；
 * 2. 门槛模块里两条子开关判定都必须先过主开关（把主开关判定从门函数里拆掉就红）；
 * 3. 快捷按钮的默认开不许被顺手改掉（用户拍板 2026-11-16，提交 9855ccbe1；翻默认是产品决策，不是缺陷修法）。
 *
 * 扫描是源码文本级的，因此拦不住刻意绕开的写法（先取到局部变量再判定、把开关读进别的数据结构、
 * 或在设置页等非执行点直读）；`configure()` 那类新旧值比较（行内带 `next.`）按白名单放过，
 * 它是变更检测不是门控判定——这是本锁已知的开口，行为面由 `tests/dom/listQuickActionMainGate.test.ts`
 * 与 `apps/extension/src/shared/utils/listEnhancementGates.test.ts` 兜住。
 *
 * MUTATION NOTES（12-04 变异读数，均为临时植入→当场还原）：
 * - M1 把门函数里的主开关短路删掉 → 行为锁 2 条红（主关+子开、中途关掉残留）、门函数单元锁 1 条红、
 *   本文件「门函数内部」1 条红。
 * - M2 反向变异（主开关开就出按钮、忽略子开关）→ 行为锁「主开+子关」红、门函数单元锁红、
 *   本文件「门函数内部」同样红。
 * - M3 消费点把内联判定抄回来（import 仍留着）→ 行为锁 2 条红、本文件「执行点不再直读子开关字段」红。
 *   同一形状的 M3 **没有**让 `enhancementMultisiteConsistency` 的账本锚点锁红（7 passed）：
 *   锚点只查文件里出现过门函数名，import 没删就照样绿——所以承重的是本文件这条按行扫直读的锁。
 *   （门函数单元锁在 M3 仍绿：它锁的是门本身，不是消费点。）
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../apps/extension/src');
const GATE_MODULE = 'shared/utils/listEnhancementGates.ts';

/** 快捷按钮的执行点：这些文件只许调用门槛模块，不许直读子开关字段。 */
const EXECUTION_POINTS = [
  'features/listEnhancement/content/statusQuickActions.ts',
  'features/listEnhancement/content/favoriteQuickAction.ts',
  'features/workMetadata/content/movieStatusCards.ts',
  'features/telemetry/domain/featureCatalog.ts',
];

const SUB_SWITCH_KEYS = ['enableStatusQuickAction', 'enableListFavoriteQuickAction'];

/** 允许直读开关字段的唯一形状：新旧值比较（配置变更检测），不是门控判定。 */
const CHANGE_DETECTION = /\bnext\./;

function readSource(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

function directReadLines(source: string): string[] {
  const pattern = new RegExp(`\\.(${SUB_SWITCH_KEYS.join('|')})\\b`);
  return source.split('\n').filter((line) => pattern.test(line) && !CHANGE_DETECTION.test(line));
}

/**
 * 取单个导出函数的函数体：从它的声明起，到下一个 export function 为止。
 * 不这样切的话，前一个函数的断言会读到后一个函数里的主开关判定，形同没锁。
 */
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`export function ${name}(`);
  expect(start, `${GATE_MODULE} 里找不到 ${name}`).toBeGreaterThan(-1);
  const rest = source.slice(start + `export function ${name}(`.length);
  const next = rest.indexOf('export function ');
  return next === -1 ? rest : rest.slice(0, next);
}

describe('列表快捷按钮门控的单一事实源', () => {
  it('门槛模块存在，执行点不再直读子开关字段做判定', () => {
    expect(fs.existsSync(path.join(SRC, GATE_MODULE)), `缺门槛模块 ${GATE_MODULE}`).toBe(true);
    for (const rel of EXECUTION_POINTS) {
      const offenders = directReadLines(readSource(rel));
      expect(offenders, `${rel} 又自己写了一份开关判定（应改走 ${GATE_MODULE}）：\n${offenders.join('\n')}`).toEqual([]);
    }
  });

  it('执行点都 import 了门槛模块（不是各自内联判定）', () => {
    for (const rel of EXECUTION_POINTS) {
      const source = readSource(rel);
      expect(source, `${rel} 未引用 ${GATE_MODULE}`).toContain('shared/utils/listEnhancementGates');
    }
  });

  it('门函数内部：两条子开关判定都先过主开关', () => {
    const gate = readSource(GATE_MODULE);
    const bodies = {
      isListStatusQuickActionEnabled: functionBody(gate, 'isListStatusQuickActionEnabled'),
      isListFavoriteQuickActionEnabled: functionBody(gate, 'isListFavoriteQuickActionEnabled'),
      isMovieCardStatusQuickActionEnabled: functionBody(gate, 'isMovieCardStatusQuickActionEnabled'),
    };
    for (const name of ['isListStatusQuickActionEnabled', 'isListFavoriteQuickActionEnabled'] as const) {
      expect(bodies[name], `${name} 缺主开关短路，子开关会越过主开关生效`)
        .toContain('if (!isListEnhancementEnabled(settings)) return false;');
    }
    expect(bodies.isMovieCardStatusQuickActionEnabled, 'isMovieCardStatusQuickActionEnabled 缺主开关判定')
      .toContain('enabled !== true');
  });

  it('快捷按钮默认开（9855ccbe1 用户拍板）三处齐在，收门不得顺手翻默认', () => {
    const holders = [
      'utils/config.ts',
      'features/listEnhancement/domain/config.ts',
      'apps/dashboard/pages/settings/enhancement/enhancementSettingsModel.ts',
    ];
    for (const rel of holders) {
      expect(readSource(rel), `${rel} 里 enableStatusQuickAction 的默认值不再是 true（改默认值是产品决策）`)
        .toContain('enableStatusQuickAction: true');
    }
  });
});
