/** @file javdbSourceBootstrap.test.ts @description 新来源入口失败不阻断JavDB原功能 @module tests/dom */
import { afterEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ start: vi.fn(), source: vi.fn(), settings: {} }));
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
vi.mock('../../apps/extension/src/apps/content/contentBootstrapLifetime', () => ({
  createContentBootstrap: (options: { startJavdb(settings: unknown): Promise<void> }) => () => options.startJavdb(f.settings),
}));
vi.mock('../../apps/extension/src/apps/content/javdbContent', () => ({ startJavdbContent: f.start }));
afterEach(() => { vi.resetModules(); vi.clearAllMocks(); vi.restoreAllMocks(); });
it('continues the old runtime when source initialization throws', async () => {
  vi.doMock('../../apps/extension/src/apps/content/javdbSourceContent', () => ({ startJavdbSourceContent: f.source }));
  f.source.mockImplementationOnce(() => { throw new Error('synthetic initialization failure'); });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { onExecute } = await import('../../apps/extension/src/apps/content/bootstrap');
  await onExecute(); expect(f.start).toHaveBeenCalledWith(f.settings);
});
it('continues the old runtime when the optional source module fails to load', async () => {
  vi.doMock('../../apps/extension/src/apps/content/javdbSourceContent', () => { throw new Error('synthetic chunk failure'); });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { onExecute } = await import('../../apps/extension/src/apps/content/bootstrap');
  await onExecute(); expect(f.start).toHaveBeenCalledWith(f.settings);
});
