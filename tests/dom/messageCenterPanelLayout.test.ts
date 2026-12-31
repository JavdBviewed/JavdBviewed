/**
 * @file messageCenterPanelLayout.test.ts
 * @description 消息中心面板纵向布局契约：头部/分类/搜索固定不压缩，只有消息列表滚动
 * @module tests/dom
 *
 * 立约原因：面板是受 max-height 约束的纵向 flex 容器。分类行带 overflow-x: auto，
 * 按规范它的最小高度算 0，又没有 flex: none，于是列表内容把整列撑高时它会被按比例压扁，
 * 分类按钮被裁掉半截、看上去和搜索框叠在一起（2027-01 实测 chiprow 从 38px 压到 20px）。
 */
import { describe, expect, it } from 'vitest';
import { MESSAGE_CENTER_CSS } from '../../apps/extension/src/features/messageCenter/ui/messageCenterStyles';

/** 取某个顶层规则块的声明文本；找不到直接失败，避免改名后测试静默通过 */
function blockOf(selector: string): string {
  const start = MESSAGE_CENTER_CSS.indexOf(`\n${selector} {\n`);
  expect(start, `CSS 里找不到规则 ${selector}`).toBeGreaterThanOrEqual(0);
  const end = MESSAGE_CENTER_CSS.indexOf('\n}', start);
  expect(end).toBeGreaterThan(start);
  return MESSAGE_CENTER_CSS.slice(start, end);
}

describe('消息中心面板纵向布局契约', () => {
  it('头部、分类行、搜索行、分割线与底栏都不参与压缩', () => {
    for (const selector of [
      '.jdb-msgc-head',
      '.jdb-msgc-chiprow',
      '.jdb-msgc-searchrow',
      '.jdb-msgc-divider',
      '.jdb-msgc-banner',
      '.jdb-msgc-foot',
    ]) {
      expect(blockOf(selector), `${selector} 缺少 flex: none`).toContain('flex: none;');
    }
  });

  it('分类行只横向滚动，不纵向滚动', () => {
    const chiprow = blockOf('.jdb-msgc-chiprow');
    expect(chiprow).toContain('overflow-x: auto;');
    expect(chiprow).toContain('overflow-y: hidden;');
  });

  it('只有消息列表是滚动区', () => {
    const body = blockOf('.jdb-msgc-body');
    expect(body).toContain('flex: 1;');
    expect(body).toContain('min-height: 0;');
    expect(body).toContain('overflow-y: auto;');
  });
});
