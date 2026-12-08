/**
 * @file mediaStateDiagPanelMount.test.ts
 * @description 「这条为什么没算已看」上界面的同源锁：入口确实挂在媒体库页、判定仍只有内核一处出处、
 * 界面文案的人话表与内核九环同源、控制台兜底入口没被删、零新增消息类型与存储键
 * @module tests/regression
 *
 * 立约原因（12-08）：这条取证链的渲染函数与宿主节点分家的翻车已经发生过两次
 * （同步结果条空转约 15 个月、12-01「媒体影片资料同步」面板整块静默消失，
 * 判例见 tests/regression/syncResultBannerTargets.test.ts 与 mediaMetadataBatchesSyncMount.test.ts）。
 * 这次把入口搬上媒体库页，同一形状再来一次的话，界面会安静地少一块、类型检查不出声。
 *
 * 本文件锁七件事，逐条写清拦得住什么：
 * 1. 面板节点标识只有一处定义、页面按它挂节点（拦：两处各写一个 id，或页面不再画这块）；
 * 2. 媒体库页仍然把 isActive 交给面板（拦：改版时把「切走收起」接线丢了，面板在后台留着可点）；
 * 3. 判定只来自现成内核：面板调 runMediaStateDiag，且界面三个文件里不许出现判定函数名
 *    （拦：在界面里另写一套「算不算已看」的判断——那正是这次要消灭的重复）；
 * 4. 九环的人话表与内核的环号同源（拦：内核加了第 10 环，界面表没跟上）；
 * 5. 禁用词表里每个词都有替换规则（拦：往禁用表加词却忘了换法，界面就会漏内部说法）；
 * 6. 控制台兜底入口保留（拦：为了「改成界面入口」把 window.__JAVDB_MEDIA_STATE_DIAG__ 删了）；
 * 7. 界面这一侧零新增消息类型 / 存储键 / 开关（拦：顺手在界面里发新消息或另存一份状态）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BANNED_DIAG_WORDS,
  DIAG_RING_NAMES,
  DIAG_RING_NEXT_STEPS,
} from '../../apps/extension/src/apps/dashboard/pages/media/mediaStateDiagWords';
import { MEDIA_STATE_DIAG_PANEL_ID } from '../../apps/extension/src/apps/dashboard/pages/media/mediaStateDiagReadout';

const root = process.cwd();
const READOUT_SOURCE = 'apps/extension/src/apps/dashboard/pages/media/mediaStateDiagReadout.ts';
const WORDS_SOURCE = 'apps/extension/src/apps/dashboard/pages/media/mediaStateDiagWords.ts';
const PANEL_SOURCE = 'apps/extension/src/apps/dashboard/pages/media/MediaStateDiagPanel.tsx';
const PAGE_SOURCE = 'apps/extension/src/apps/dashboard/pages/media/MediaLibraryPage.tsx';
const KERNEL_SOURCE = 'apps/extension/src/dashboard/mediaStateDiagEntry.ts';
const BOOTSTRAP_SOURCE = 'apps/extension/src/apps/dashboard/bootstrap.ts';
/** 界面三个新文件：新增内容只许落在这几处，扫描范围也以此为准。 */
const UI_FILES = [READOUT_SOURCE, WORDS_SOURCE, PANEL_SOURCE];
/** 判定实现的函数名：这些出现在界面文件里就说明判定被抄了一份。 */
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
  return readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('这条为什么没算已看 · 面板落点与节点标识同源', () => {
  it('节点标识有且只有一处定义，且不是空串', () => {
    const source = readSource(READOUT_SOURCE);
    const definitions = source.match(/export const MEDIA_STATE_DIAG_PANEL_ID\s*=\s*'[^']+'/g) ?? [];
    expect(definitions, '面板节点标识应当在 mediaStateDiagReadout.ts 里定义一次').toHaveLength(1);
    expect(MEDIA_STATE_DIAG_PANEL_ID, '标识应当是非空字符串').not.toBe('');
  });

  it('媒体库页确实画了这块面板，并把「在不在用户眼前」交给它', () => {
    const page = readSource(PAGE_SOURCE);
    expect(page, '媒体库页不再画「这条为什么没算已看」，界面上就没有这个入口了').toContain('<MediaStateDiagPanel');
    expect(page, '面板必须收到 isActive，否则切走标签页也收不起来').toContain('<MediaStateDiagPanel isActive={isActive} />');
    expect(page).toContain("from './MediaStateDiagPanel'");
  });

  it('面板按常量给自己的根节点打标识，别处不再抄一份字面量', () => {
    const panel = readSource(PANEL_SOURCE);
    expect(panel, '面板应当按 MEDIA_STATE_DIAG_PANEL_ID 挂节点').toContain('id={MEDIA_STATE_DIAG_PANEL_ID}');
    for (const file of UI_FILES) {
      const source = readSource(file);
      const literals = source.match(/'media-state-diag'/g) ?? [];
      expect(literals, `${file} 里不该再出现 "${MEDIA_STATE_DIAG_PANEL_ID}" 的字面量（除定义处）`)
        .toHaveLength(file === READOUT_SOURCE ? 1 : 0);
    }
  });
});

describe('这条为什么没算已看 · 判定只有内核一处出处', () => {
  it('面板调现成取证入口，界面文件里不出现判定函数名', () => {
    const panel = readSource(PANEL_SOURCE);
    expect(panel, '面板要复用 mediaStateDiagEntry 的 runMediaStateDiag').toContain('runMediaStateDiag');
    for (const file of UI_FILES) {
      const source = readSource(file);
      for (const symbol of JUDGMENT_SYMBOLS) {
        expect(source, `${file} 里出现了判定实现 ${symbol}()：判定被抄第二份了`).not.toContain(`${symbol}(`);
      }
    }
  });

  it('九环的人话表跟着内核的环号走（内核多一环、少一环都在这里红）', () => {
    const kernel = readSource(KERNEL_SOURCE);
    const ringNumbers = new Set<string>();
    for (const match of kernel.matchAll(/push\(\s*(\d+)\s*,\s*'[^']+'/g)) ringNumbers.add(match[1]);
    expect(ringNumbers.size, `内核里的环号应当是 1..9，实际读到 ${[...ringNumbers].sort().join(', ')}`)
      .toBe(DIAG_RING_NAMES.length);
    expect(DIAG_RING_NAMES).toHaveLength(DIAG_RING_NEXT_STEPS.length);
    for (const [index, name] of DIAG_RING_NAMES.entries()) {
      expect(name.trim(), `第 ${index + 1} 环少了人话名字`).not.toBe('');
      expect(DIAG_RING_NEXT_STEPS[index]?.trim(), `第 ${index + 1} 环少了下一步`).not.toBe('');
    }
  });

  it('禁用词表里每个词都配了替换', () => {
    const words = readSource(WORDS_SOURCE);
    const rules = words.match(/const PLAIN_WORD_RULES[\s\S]*?\n\];/)?.[0] ?? '';
    for (const banned of BANNED_DIAG_WORDS) {
      // 「第 N 环」是允许的写法（界面就用这一句），它不在替换表里，靠词表自身不含它来保证
      if (banned === '第 ') continue;
      expect(rules, `"${banned}" 列在禁用词里但没配替换：界面上会漏内部说法`).toContain(banned);
    }
  });
});

describe('这条为什么没算已看 · 控制台兜底入口保留', () => {
  it('内核仍然导出并安装控制台入口，装载接线没被删', () => {
    const kernel = readSource(KERNEL_SOURCE);
    expect(kernel).toMatch(/export function installMediaStateDiagConsoleEntry/);
    expect(kernel).toContain('__JAVDB_MEDIA_STATE_DIAG__');
    const bootstrap = readSource(BOOTSTRAP_SOURCE);
    expect(bootstrap, '控制台兜底入口被删了：现有验证用例与人工实勘都靠它').toContain('installMediaStateDiagConsoleEntry()');
  });

  it('内核头注释写明界面是主入口、控制台是兜底', () => {
    const kernel = readSource(KERNEL_SOURCE);
    const head = kernel.slice(0, 4000);
    expect(head, '内核头注释要说明现在的主入口在媒体库页').toContain('界面是主入口');
    expect(head).toContain('控制台是兜底');
  });
});

describe('这条为什么没算已看 · 界面这一侧零新增通道', () => {
  it('界面文件里不发消息、不读存储键、不碰 chrome.storage', () => {
    for (const file of UI_FILES) {
      const source = readSource(file);
      expect(source, `${file} 里出现了 sendRuntimeMessage：这条链应当只读取证内核`).not.toContain('sendRuntimeMessage');
      expect(source, `${file} 里出现了 chrome.storage：读数据由内核负责`).not.toContain('chrome.storage');
      expect(source, `${file} 里出现了 STORAGE_KEYS：不许新增存储键`).not.toContain('STORAGE_KEYS');
      expect(source, `${file} 里出现了运行时消息类型`).not.toMatch(/type:\s*'[A-Z0-9_]+:/);
    }
  });

  it('面板不排定时器、不开闹钟（取证是点一次问一次）', () => {
    const panel = readSource(PANEL_SOURCE);
    expect(panel).not.toMatch(/setInterval\s*\(/);
    expect(panel).not.toMatch(/setTimeout\s*\(/);
    expect(panel).not.toContain('chrome.alarms');
  });
});
