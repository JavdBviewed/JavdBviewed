/**
 * @vitest-environment jsdom
 * @file AlertBox.test.tsx
 * @description 设置页通用高亮框（AlertBox）渲染契约：必须消费共享 .c-alert 体系，四态映射、图标策略与语义角色
 * @module apps/dashboard/pages/settings/shared
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AlertBox } from './AlertBox';

describe('AlertBox（通用高亮框原语）', () => {
  it('消费共享 .c-alert 体系：根节点固定 c-alert + 四态 tone 类', () => {
    const cases = [
      ['info', 'c-alert c-alert--info'],
      ['success', 'c-alert c-alert--success'],
      ['warn', 'c-alert c-alert--warning'],
      ['danger', 'c-alert c-alert--error'],
    ] as const;
    for (const [type, expected] of cases) {
      const html = renderToStaticMarkup(
        createElement(AlertBox, { type }, '正文'),
      );
      expect(html).toContain(`class="${expected}"`);
    }
  });

  it('type 缺省为 info', () => {
    const html = renderToStaticMarkup(createElement(AlertBox, null, '正文'));
    expect(html).toContain('c-alert--info');
  });

  it('children 支持 JSX 子节点并落位 c-alert__message', () => {
    const html = renderToStaticMarkup(
      createElement(
        AlertBox,
        { type: 'warn' },
        createElement('strong', null, '重点'),
        '尾部文本',
      ),
    );
    expect(html).toContain('c-alert__message');
    expect(html).toContain('<strong>重点</strong>');
    expect(html).toContain('尾部文本');
  });

  it('图标策略：缺省按 tone 自动渲染 aria-hidden 图标；icon=null 关闭；icon 覆写自定义', () => {
    const auto = renderToStaticMarkup(createElement(AlertBox, { type: 'success' }, 'x'));
    expect(auto).toContain('c-alert__icon');
    const none = renderToStaticMarkup(
      createElement(AlertBox, { type: 'success', icon: null }, 'x'),
    );
    expect(none).not.toContain('c-alert__icon');
    const custom = renderToStaticMarkup(
      createElement(AlertBox, { type: 'warn', icon: '◆' }, 'x'),
    );
    expect(custom).toContain('c-alert__icon');
    expect(custom).toContain('◆');
  });

  it('role 缺省 note（对齐迁移前的 input-description role="note" 语义），可显式 status', () => {
    expect(renderToStaticMarkup(createElement(AlertBox, null, 'x'))).toContain('role="note"');
    expect(
      renderToStaticMarkup(createElement(AlertBox, { role: 'status' }, 'x')),
    ).toContain('role="status"');
  });

  it('title 可选：提供时渲染 c-alert__title，缺省不渲染空节点', () => {
    const withTitle = renderToStaticMarkup(
      createElement(AlertBox, { type: 'danger', title: '注意' }, 'x'),
    );
    expect(withTitle).toContain('c-alert__title');
    expect(withTitle).toContain('注意');
    const withoutTitle = renderToStaticMarkup(createElement(AlertBox, null, 'x'));
    expect(withoutTitle).not.toContain('c-alert__title');
  });

  it('className 追加不影响共享 tone 类（禁止另起炉灶由消费方自带框样式兜底）', () => {
    const html = renderToStaticMarkup(
      createElement(AlertBox, { type: 'info', className: 'mt-1' }, 'x'),
    );
    expect(html).toContain('c-alert c-alert--info mt-1');
  });
});
