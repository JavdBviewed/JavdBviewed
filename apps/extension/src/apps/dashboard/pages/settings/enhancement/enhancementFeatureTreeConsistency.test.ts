/**
 * @file enhancementFeatureTreeConsistency.test.ts
 * @description V4 左树 switchMode ⇔ 卡片主开关真实形态 机判一致性（11-20-tree-forced-toggle）。
 *              起因：用户报障「像强制开启的功能"列表显示控制"，在侧边栏居然滑块能滑得动」——
 *              卡头为 disabled 恒开断言（enableListDisplayControl 不在 form），树却登记 toggle，
 *              行内滑块实际翻的是「允许容器横向扩展」子选项（名实不符）。
 *              形态（沿用 layout.test 静态源码对账 + META≡注册表机判先例）：
 *              - toggle 行   ⇔ masterKey 在 form 默认值表，且为卡 section 首开关行、非 disabled；
 *              - alwaysOn 行 ⇔ 卡 section 首开关行为 disabled 恒开断言（卡头不可动）；
 *              - none 行     ⇔ 卡无单一总开关：首行非 disabled，masterKey 为 section 内真实可动的
 *                              子开关代理，且 section 至少两行独立开关；
 *              - external 行 ⇔ masterKey 为 null（跨线路会话后端态，卡不走 SettingSection）；
 *              - 反向防漂移：任一 tab 源 section 首开关行 disabled ⇒ 该卡必须已登记且 switchMode='alwaysOn'
 *                （新卡登记成 toggle 即红）；section 标题必须有注册节点（标题漂移即红）。
 *              动态 disabled（disabled={expr}）不算恒开断言：只有布尔简写 `disabled` 才是强制形态。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ENHANCEMENT_FEATURE_TREE,
  findFeatureNodeBySlug,
  findFeatureNodeByTitle,
  type EnhancementFeatureTabId,
} from './enhancementFeatureTree';

const here = dirname(fileURLToPath(import.meta.url));

const TAB_FILES: Record<EnhancementFeatureTabId, string> = {
  list: 'ListTab.tsx',
  video: 'VideoTab.tsx',
  actor: 'ActorTab.tsx',
  other: 'OtherTab.tsx',
};

type ToggleRowFact = { id: string; disabled: boolean };
type SectionFact = { title: string; rows: ToggleRowFact[] };

/** 逐 tab 源提取 <SettingSection title="X"> 块及其内部自闭合 <SettingToggleRow … /> 首行/逐行事实 */
function parseSections(file: string): SectionFact[] {
  const src = readFileSync(join(here, file), 'utf8');
  const marks = [...src.matchAll(/<SettingSection\s+title="([^"]+)"/g)];
  return marks.map((m, k) => {
    const body = src.slice(m.index, k + 1 < marks.length ? marks[k + 1].index : src.length);
    const rows: ToggleRowFact[] = [];
    for (const r of body.matchAll(/<SettingToggleRow\b([\s\S]*?)\/>/g)) {
      const tag = r[1];
      const id = tag.match(/\bid="([^"]+)"/)?.[1] ?? tag.match(/\bid=\{[^}]*'([^']+)'\}/)?.[1] ?? '(dyn)';
      // 恒开断言 = 布尔简写 disabled；disabled={expr} 是条件禁用，不算强制形态
      const disabled = /\bdisabled\s*(?:\n|[\s/>])/.test(tag) && !/\bdisabled=\{/.test(tag);
      rows.push({ id, disabled });
    }
    return { title: m[1], rows };
  });
}

/** section 按 tabId|title 键控（同名标题跨 tab 不互串） */
const sectionsByTabTitle = new Map<string, SectionFact>();
for (const [tabId, file] of Object.entries(TAB_FILES) as Array<[EnhancementFeatureTabId, string]>) {
  for (const s of parseSections(file)) sectionsByTabTitle.set(`${tabId}|${s.title}`, s);
}

/** form 默认值表顶层键（DEFAULT_ENHANCEMENT_SETTINGS_FORM 对象字面量，括号配对取块） */
const modelSrc = readFileSync(join(here, 'enhancementSettingsModel.ts'), 'utf8');
const defAnchor = modelSrc.indexOf('DEFAULT_ENHANCEMENT_SETTINGS_FORM: EnhancementSettingsFormState = {');
let formKeys = new Set<string>();
if (defAnchor >= 0) {
  const tail = modelSrc.slice(defAnchor);
  const open = tail.indexOf('{');
  let depth = 0;
  let close = -1;
  for (let i = open; i < tail.length; i++) {
    if (tail[i] === '{') depth++;
    else if (tail[i] === '}' && --depth === 0) {
      close = i;
      break;
    }
  }
  formKeys = new Set([...tail.slice(open, close + 1).matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]));
}

function rowsOf(node: (typeof ENHANCEMENT_FEATURE_TREE)[number]): SectionFact {
  const sec = sectionsByTabTitle.get(`${node.tabId}|${node.title}`);
  if (!sec) throw new Error(`未在 ${TAB_FILES[node.tabId]} 找到 section：${node.title}`);
  return sec;
}

describe('树 switchMode ⇔ 卡片形态 机判一致性', () => {
  it('form 默认值表与 section 源均解析成功（机判前置防解析空转假绿）', () => {
    expect(formKeys.size).toBeGreaterThan(100);
    expect(sectionsByTabTitle.size).toBeGreaterThanOrEqual(46);
  });

  it('toggle 行 ⇔ masterKey 在 form、为卡 section 首开关行且非 disabled', () => {
    for (const node of ENHANCEMENT_FEATURE_TREE.filter((n) => n.switchMode === 'toggle')) {
      const first = rowsOf(node).rows[0];
      expect(first, `${node.slug}：卡 section 无开关行`).toBeTruthy();
      expect(node.masterKey, `${node.slug}：toggle 行必须有 masterKey`).toBeTruthy();
      expect(formKeys.has(node.masterKey as string), `${node.slug}：masterKey ${node.masterKey} 不在 form 默认值表`).toBe(true);
      expect(first!.id, `${node.slug}：卡首开关行应为 ${node.masterKey}，实际 ${first!.id}`).toBe(node.masterKey);
      expect(first!.disabled, `${node.slug}：卡首开关 ${first!.id} 已 disabled 恒开，树不得登记 toggle`).toBe(false);
    }
  });

  it('alwaysOn 行 ⇔ 卡 section 首开关行为 disabled 恒开断言', () => {
    const alwaysOn = ENHANCEMENT_FEATURE_TREE.filter((n) => n.switchMode === 'alwaysOn');
    expect(alwaysOn.map((n) => n.slug)).toEqual(expect.arrayContaining(['hd-cover', 'list-display-control']));
    for (const node of alwaysOn) {
      const first = rowsOf(node).rows[0];
      expect(first, `${node.slug}：卡 section 无开关行`).toBeTruthy();
      expect(first!.disabled, `${node.slug}：alwaysOn 但卡首开关 ${first!.id} 并非 disabled 恒开断言`).toBe(true);
    }
  });

  it('none 行 ⇔ 卡无单一总开关（首行非 disabled；masterKey 为 section 内可动子开关；至少两行）', () => {
    for (const node of ENHANCEMENT_FEATURE_TREE.filter((n) => n.switchMode === 'none')) {
      const { rows } = rowsOf(node);
      expect(rows.length, `${node.slug}：none 卡应至少两行独立开关（否则应为 toggle）`).toBeGreaterThanOrEqual(2);
      expect(rows[0]!.disabled, `${node.slug}：首开关 disabled 恒开应登记 alwaysOn 而非 none`).toBe(false);
      const proxy = rows.find((r) => r.id === node.masterKey);
      expect(proxy, `${node.slug}：代理键 ${node.masterKey} 不在卡 section 开关行中`).toBeTruthy();
      expect(proxy!.disabled, `${node.slug}：代理键 ${node.masterKey} 在卡内为 disabled，行内开关不可动`).toBe(false);
      expect(formKeys.has(node.masterKey as string), `${node.slug}：代理键 ${node.masterKey} 不在 form`).toBe(true);
    }
  });

  it('external 行 ⇔ masterKey=null（后端态卡不走 SettingSection，树只读）', () => {
    for (const node of ENHANCEMENT_FEATURE_TREE.filter((n) => n.switchMode === 'external')) {
      expect(node.masterKey, `${node.slug}：external 行不得挂 form 键`).toBeNull();
    }
  });

  it('反向防漂移：任一卡 section 首开关 disabled 恒开 ⇒ 树必须登记为 alwaysOn（新卡登记错即红）', () => {
    for (const [key, sec] of sectionsByTabTitle) {
      const [tabId, title] = key.split('|');
      const first = sec.rows[0];
      if (!first?.disabled) continue;
      const node = findFeatureNodeByTitle(title);
      expect(node, `卡「${title}」恒开但树未注册（${key}）`).toBeTruthy();
      expect(node!.tabId, `卡「${title}」tabId 漂移`).toBe(tabId);
      expect(node!.switchMode, `卡「${title}」卡头 disabled 恒开，树 switchMode=${node!.switchMode} 漂移（应 alwaysOn）`).toBe('alwaysOn');
    }
  });

  it('反向防漂移：tab 源每个 section 标题都有注册节点（标题/注册表不漂移）', () => {
    for (const key of sectionsByTabTitle.keys()) {
      const title = key.split('|')[1] as string;
      expect(findFeatureNodeByTitle(title), `section「${title}」未注册进功能树`).toBeTruthy();
    }
  });

  it('列表显示控制专项锁（用户报障 11-20）：恒开 + masterKey 保留仅作变更日志归属', () => {
    const node = findFeatureNodeBySlug('list-display-control');
    expect(node).toBeTruthy();
    expect(node!.switchMode, '卡头 enableListDisplayControl 为 disabled 恒开断言，树行必须 alwaysOn（—，不可滑）').toBe('alwaysOn');
    expect(node!.switchMode).not.toBe('toggle');
    // masterKey 保留 enableContainerExpansion：alwaysOn 后树行不再消费（渲染层只判 switchMode），
    // 该键仍服务 settingsChangeLog FIELD_CARD_INDEX 的「字段→卡名」归属，删除会让变更日志归属丢失。
    expect(node!.masterKey).toBe('enableContainerExpansion');
    expect(formKeys.has('enableListDisplayControl'), 'enableListDisplayControl 应为纯展示键（不在 form）').toBe(false);
  });
});
