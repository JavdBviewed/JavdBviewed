/**
 * @file syncResultBannerTargets.test.ts
 * @description 同步结果条的两个节点必须都在模板里，否则这段代码永远不执行
 * @module tests/regression
 *
 * 立约原因：`dataSync/ui.ts` 显示同步结果时要求 `#syncResult` 与 `#syncResultText` **同时存在**
 * 才写入文案；`2025-09-16` 那次改模板时把文案 <span> 的 id 删掉了，条件从此恒假 ——
 * 结果条在这台机器上**一次都没显示过**，而所有测试都是绿的（没人断言它可见）。
 * 这条锁把"代码要的 id"与"模板有的 id"直接对账，模板再删一次就会红。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..');
const UI = path.join(ROOT, 'apps/extension/src/dashboard/dataSync/ui.ts');
const TEMPLATE = path.join(ROOT, 'apps/extension/src/dashboard/partials/tabs/sync.html');

describe('同步结果条的取值目标', () => {
  const ui = readFileSync(UI, 'utf8');
  const html = readFileSync(TEMPLATE, 'utf8');

  it('ui.ts 仍然同时要求两个节点（前提变了要同步改这条锁）', () => {
    expect(ui).toContain("document.getElementById('syncResult')");
    expect(ui).toContain("document.getElementById('syncResultText')");
  });

  it('模板里这两个 id 都真实存在', () => {
    for (const id of ['syncResult', 'syncResultText']) {
      expect(html, `模板缺少 #${id}，结果条会静默失效`).toMatch(new RegExp(`id=["']${id}["']`));
    }
  });
});
