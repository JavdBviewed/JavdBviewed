/**
 * @file enhancementMasterGate.test.ts
 * @description 列表增强总闸：模型里的字段、设置页的控件、落盘的两处镜像，必须是同一条线
 * @module apps/dashboard/pages/settings/enhancement
 *
 * 立约原因（12-08）：`enableListEnhancement` 在模型里有字段（enhancementSettingsModel.ts:216）、
 * 有默认值（:466）、有回读映射（:821-823）、落盘时还同时写 userExperience 与 listEnhancement.enabled
 * （:953/:991）——四条线都通，唯独设置页上一个控件都没有。执行侧（javdbContent.ts:265/:522）把这个字段
 * 当列表增强的总闸读，`shared/utils/listEnhancementGates.ts` 还按它压制子开关。
 * 于是就出现了最难查的一种状态：在旧设置页把总闸关掉的人，回到新页面看到的是一排能开的子开关，
 * 点了全无反应，页面没有任何一处告诉他为什么。这不是「少个控件」，是界面在承诺机器没做的事。
 *
 * 本文件锁五件事：
 * 1. 模型字段与默认值还在（有人走「退役」这条路时，这条会强制他连用例一起改，不许悄悄删字段）；
 * 2. 回读：userExperience 显式 false → 表单 false；缺键时跟 listEnhancement.enabled 走（缺省开）；
 * 3. 落盘：两处镜像都从表单这一个值写出去，不许一边读表单一边读旧值；
 * 4. 界面：ListTab 里真有这个 id 的开关行，且 checked/onChange 绑的就是这个 form 键；
 * 5. 门禁单一入口仍在：子开关的「主开关压制」只许走 listEnhancementGates.ts，设置页不许自己拼。
 *
 * 拦不住的是把这个开关挪到别的卡里（位置属 review 面）；拦得住的是「字段留着、控件没了」的复发。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENHANCEMENT_SETTINGS_FORM,
  applyEnhancementFormToSettings,
  mapSettingsToEnhancementForm,
} from './enhancementSettingsModel';
import type { ExtensionSettings } from '../../../../../types';

const here = path.dirname(fileURLToPath(import.meta.url));
const LIST_TAB_SOURCE = path.resolve(here, 'ListTab.tsx');
const GATES_SOURCE = path.resolve(
  here,
  '../../../../../shared/utils/listEnhancementGates.ts',
);

function readSource(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

describe('列表增强总闸 · 模型与界面同一条线', () => {
  it('模型里有这个字段，默认开', () => {
    expect(DEFAULT_ENHANCEMENT_SETTINGS_FORM).toHaveProperty('enableListEnhancement');
    expect(DEFAULT_ENHANCEMENT_SETTINGS_FORM.enableListEnhancement).toBe(true);
  });

  it('回读：userExperience 显式关闭 → 表单关闭；缺键时跟 listEnhancement.enabled 走', () => {
    const off = mapSettingsToEnhancementForm({
      userExperience: { enableListEnhancement: false },
    } as Partial<ExtensionSettings>);
    expect(off.enableListEnhancement).toBe(false);

    const onByDefault = mapSettingsToEnhancementForm({
      userExperience: {},
      listEnhancement: {},
    } as Partial<ExtensionSettings>);
    expect(onByDefault.enableListEnhancement).toBe(true);

    const mirrorOff = mapSettingsToEnhancementForm({
      userExperience: {},
      listEnhancement: { enabled: false },
    } as Partial<ExtensionSettings>);
    expect(mirrorOff.enableListEnhancement, '域节镜像 enabled=false 没被读到，总闸会显示成开').toBe(false);
  });

  it('落盘：userExperience 与 listEnhancement.enabled 两处镜像都从表单这一个值写出', () => {
    const formOff = { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, enableListEnhancement: false };
    const settingsOff = applyEnhancementFormToSettings({} as ExtensionSettings, formOff);
    expect(settingsOff.userExperience.enableListEnhancement).toBe(false);
    expect(settingsOff.listEnhancement?.enabled, '域节镜像没跟着写，内容脚本读两处会得出两个结论').toBe(false);

    const formOn = { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, enableListEnhancement: true };
    const settingsOn = applyEnhancementFormToSettings(settingsOff, formOn);
    expect(settingsOn.userExperience.enableListEnhancement).toBe(true);
    expect(settingsOn.listEnhancement?.enabled).toBe(true);
  });

  it('界面：ListTab 里有一行 id=enableListEnhancement 的开关，绑的就是这个 form 键', () => {
    const source = readSource(LIST_TAB_SOURCE);
    const row = source.match(/<SettingToggleRow\b[^>]*id="enableListEnhancement"[\s\S]*?\/>/);
    expect(row, 'ListTab 里找不到 enableListEnhancement 的开关行：字段又变成「模型里有、界面没控件」').toBeTruthy();
    const tag = row![0];
    expect(tag, '开关没绑表单值').toContain('checked={form.enableListEnhancement}');
    expect(tag, '开关的改动没写回表单').toContain("setToggle('enableListEnhancement'");
    expect(tag, '开关被画成 disabled 恒开：用户就再也关不掉总闸').not.toMatch(/\bdisabled\b(?!=\{)/);
  });

  it('子开关的主开关压制只走 listEnhancementGates.ts，设置页不自己拼条件', () => {
    const gates = readSource(GATES_SOURCE);
    for (const fn of [
      'isListEnhancementEnabled',
      'isListStatusQuickActionEnabled',
      'isListFavoriteQuickActionEnabled',
    ]) {
      expect(gates, `门禁单一入口少了 ${fn}`).toContain(`export function ${fn}`);
    }
    // 设置页侧只许有「显示这一行开关」的判断，不许把「主开关 && 子开关」的结论在页面里重算一遍
    const listTab = readSource(LIST_TAB_SOURCE);
    expect(listTab, '设置页不该按总闸去改写子开关的取值').not.toMatch(/enableListEnhancement\s*&&\s*form\./);
  });
});
