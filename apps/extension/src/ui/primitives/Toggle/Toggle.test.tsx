/**
 * @file Toggle.test.tsx
 * @description Toggle 基础渲染合约
 * @module ui/primitives
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Toggle } from './Toggle';

describe('Toggle primitive', () => {
  it('renders switch role and label', () => {
    const html = renderToStaticMarkup(
      createElement(Toggle, { label: '自动检查', defaultChecked: true }),
    );
    expect(html).toContain('role="switch"');
    expect(html).toContain('自动检查');
    expect(html).toContain('checked');
  });

  it('off 态轨道带 1px 语义边框，浅色主题不再淡到不可见', () => {
    const html = renderToStaticMarkup(
      createElement(Toggle, { label: '演员穿透', defaultChecked: false }),
    );
    // 轨道 span（aria-hidden 的 inset-0 元素）须含语义边框 token
    expect(html).toMatch(/class="[^"]*absolute inset-0[^"]*border border-\[var\(--color-border\)\][^"]*"/);
  });

  it('开启态边框转透明，不遮挡主色填充', () => {
    const html = renderToStaticMarkup(
      createElement(Toggle, { label: '演员穿透', defaultChecked: true }),
    );
    expect(html).toMatch(/class="[^"]*absolute inset-0[^"]*peer-checked:border-transparent[^"]*"/);
  });
});
