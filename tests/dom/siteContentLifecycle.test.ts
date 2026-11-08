/**
 * @file siteContentLifecycle.test.ts
 * @description 页面挂载取消与清理测试
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSitePageSession, createSiteRegistry, javdbAdapter } from '../../apps/extension/src/features/siteSupport';

const markup = `<div class="movie-list"><div class="item"><a href="/v/Example"><div class="video-title"><strong>ABC-001</strong> Example</div></a></div></div>`;
const registry = createSiteRegistry([{ adapter: javdbAdapter, origins: ['https://javdb.com'] }]);

describe('content adapter page lifetime', () => {
  beforeEach(() => { document.body.innerHTML = markup; });

  it('mounts once per page instance and cleans up on replacement and disposal', () => {
    const dispose = vi.fn();
    const mount = vi.fn(() => dispose);
    const session = createSitePageSession({ registry, mount });
    const input = { document, url: 'https://javdb.com/', pageInstanceId: 'one' };
    session.update(input);
    session.update(input);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();
    session.update({ ...input, pageInstanceId: 'two' });
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(mount).toHaveBeenCalledTimes(2);
    session.dispose(); session.dispose();
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('aborts the previous page before mounting the next and supplies a stale-result fence', () => {
    const signals: AbortSignal[] = [];
    const session = createSitePageSession({ registry, mount: (_page, signal) => { signals.push(signal); return () => {}; } });
    session.update({ document, url: 'https://javdb.com/', pageInstanceId: 'one' });
    session.update({ document, url: 'https://javdb.com/search?q=ABC-001', pageInstanceId: 'one' });
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    session.dispose();
    expect(signals[1].aborted).toBe(true);
  });

  it('leaves no bindings or active mount when the next page is unsupported', () => {
    const dispose = vi.fn(); const mount = vi.fn(() => dispose);
    const session = createSitePageSession({ registry, mount });
    session.update({ document, url: 'https://javdb.com/', pageInstanceId: 'one' });
    session.update({ document, url: 'https://javdb.com/login', pageInstanceId: 'two' });
    expect(dispose).toHaveBeenCalledOnce();
    expect(mount).toHaveBeenCalledOnce();
  });

  it('can retry content after a previously unsupported document becomes ready', () => {
    const mount = vi.fn(() => () => {});
    const session = createSitePageSession({ registry, mount });
    document.body.innerHTML = '';
    const input = { document, url: 'https://javdb.com/', pageInstanceId: 'one' };
    session.update(input);
    expect(mount).not.toHaveBeenCalled();
    document.body.innerHTML = markup;
    session.update(input);
    expect(mount).toHaveBeenCalledOnce();
    session.dispose();
  });

  it('releases a mount that disposes its own page before returning cleanup', () => {
    const cleanup = vi.fn(); const onPage = vi.fn();
    const session = createSitePageSession({ registry, onPage, mount: () => { session.dispose(); return cleanup; } });
    session.update({ document, url: 'https://javdb.com/', pageInstanceId: 'one' });
    expect(cleanup).toHaveBeenCalledOnce();
    expect(onPage).not.toHaveBeenCalled();
  });

  it('releases an observer whose immediate callback disposes the page', () => {
    const cleanup = vi.fn(); let calls = 0;
    const observable = createSiteRegistry([{ adapter: { ...javdbAdapter, siteId: 'synthetic',
      observe: (_context, _document, initial, onPage) => { onPage(initial); return cleanup; },
    }, origins: ['https://catalog.example'] }]);
    const session = createSitePageSession({ registry: observable, onPage: () => { if (++calls === 2) session.dispose(); } });
    session.update({ document, url: 'https://catalog.example/', pageInstanceId: 'one' });
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('releases cancellation state after mount failure so a later explicit attempt can succeed', () => {
    let signal: AbortSignal | undefined;
    const mount = vi.fn((_page, current: AbortSignal) => { signal = current; throw new Error('mount failed'); });
    const session = createSitePageSession({ registry, mount });
    const input = { document, url: 'https://javdb.com/', pageInstanceId: 'one' };
    expect(() => session.update(input)).toThrow('mount failed');
    expect(signal?.aborted).toBe(true);
    mount.mockImplementation(() => () => {});
    session.update(input);
    expect(mount).toHaveBeenCalledTimes(2);
    session.dispose();
  });
});
