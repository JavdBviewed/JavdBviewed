/**
 * @vitest-environment jsdom
 * @file MediaCover.test.tsx
 * @description 媒体封面渲染合约：文档流高度框；图片经懒加载+限流后挂载；图片显示闸关零请求
 * @module ui/primitives
 */
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MediaCover } from './MediaCover';
import { setImageDisplayEnabled } from '../../../apps/dashboard/imageDisplay';

describe('MediaCover primitive', () => {
  it('renders frame + absolute art layers', () => {
    const html = renderToStaticMarkup(
      createElement(MediaCover, {
        artStyle: { background: 'red' },
        footer: 'footer',
      }),
    );
    expect(html).toContain('ui-media-cover__frame');
    expect(html).toContain('ui-media-cover__art');
    expect(html).toContain('footer');
    expect(html).not.toContain('ui-media-cover__ratio');
  });

  it('defers remote image src until lazy gate (static markup has no img yet)', () => {
    const html = renderToStaticMarkup(
      createElement(MediaCover, {
        imageUrl: 'http://example.com/a.jpg?api_key=x',
        alt: 'SSIS-001',
        lazy: true,
      }),
    );
    // 静态渲染不跑 effect：先占位，不把全表 URL 打进 DOM
    expect(html).toContain('ui-media-cover--fit-contain');
    expect(html).toContain('ui-media-cover__frame');
    expect(html).not.toContain('http://example.com/a.jpg?api_key=x');
  });
});

describe('MediaCover 图片显示闸', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    setImageDisplayEnabled(true);
    act(() => root.unmount());
  });

  it('闸关：不渲染 img（零请求），渲染占位 art 层；重开即时挂图', async () => {
    setImageDisplayEnabled(false);
    await act(async () => {
      root.render(createElement(MediaCover, {
        imageUrl: 'https://remote.example/cover.jpg',
        alt: 'SSIS-001',
      }));
      await Promise.resolve();
    });

    expect(host.querySelector('img')).toBeNull();
    expect(host.innerHTML).not.toContain('remote.example');
    expect(host.querySelector('.ui-media-cover__art')).toBeTruthy();

    // 重开闸：effect 重新排队（限流门 40ms pump），无需刷新即出图
    await act(async () => {
      setImageDisplayEnabled(true);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    const img = host.querySelector('img');
    expect(img?.getAttribute('src')).toBe('https://remote.example/cover.jpg');
  });
});
