/** @file sourceBackup.test.tsx @description 来源资料导入预览、确认、失败与卸载隔离 @module tests/dom */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SourceBackup } from '../../apps/extension/src/apps/dashboard/pages/sources/SourceBackup';
import { sendRuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: vi.fn() }));
const send = vi.mocked(sendRuntimeMessage); const imported = vi.fn();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined; let host: HTMLDivElement;
async function mount() { host = document.createElement('div'); document.body.append(host); root = createRoot(host); await act(async () => { root?.render(createElement(SourceBackup, { onImported: imported })); }); }
async function click(text: string) { const button = [...host.querySelectorAll('button')].find(b => b.textContent === text); if (!button) throw new Error('button missing'); await act(async () => { button.click(); }); }
async function selectFile(bytes: ArrayBuffer | Promise<ArrayBuffer>) {
  const input = host.querySelector('input')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [{ size: 1, arrayBuffer: () => Promise.resolve(bytes) }] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
}
const file = () => new TextEncoder().encode(JSON.stringify(sourceBackupFixture())).buffer;
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; host?.remove(); vi.resetAllMocks(); });
it('previews counts without writing and cancellation clears the pending import', async () => {
  await mount(); await selectFile(file());
  expect(host.textContent).toContain('1 份来源资料、1 条状态和 2 条资料变化'); expect(send).not.toHaveBeenCalled();
  await click('取消'); expect(host.querySelector('[aria-label="资料导入预览"]')).toBeNull(); expect(imported).not.toHaveBeenCalled();
});
it('requires confirmation and reports preserved local records without claiming replacement', async () => {
  await mount(); await selectFile(file());
  send.mockResolvedValueOnce({ success: true, summary: { addedStates: 0, keptStates: 1, addedSources: 0, keptSources: 1, addedObservations: 0 } });
  await click('确认补充导入');
  expect(send).toHaveBeenCalledWith({ type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(sourceBackupFixture()) });
  expect(host.textContent).toContain('保留本机已有的 1 份资料、1 条状态'); expect(imported).toHaveBeenCalledOnce();
});
it('retains a valid preview after a write failure for an explicit retry', async () => {
  await mount(); await selectFile(file()); send.mockResolvedValueOnce({ success: false, error: 'private value' });
  await click('确认补充导入'); expect(host.textContent).toContain('导入失败'); expect(host.textContent).not.toContain('private value');
  expect(host.querySelector('[aria-label="资料导入预览"]')).not.toBeNull(); expect(imported).not.toHaveBeenCalled();
});
it('rejects invalid UTF-8 and malformed backup data before messaging', async () => {
  await mount(); await selectFile(new Uint8Array([0xc0, 0x80]).buffer); expect(host.textContent).toContain('无法读取');
  await selectFile(new TextEncoder().encode('{"format":"javdb-source-library"}').buffer);
  expect(host.querySelector('[aria-label="资料导入预览"]')).toBeNull(); expect(send).not.toHaveBeenCalled();
});
it('drops a late file read after the page is unmounted', async () => {
  await mount(); let finish: (bytes: ArrayBuffer) => void = () => {};
  await selectFile(new Promise<ArrayBuffer>(resolve => { finish = resolve; }));
  await act(async () => root?.unmount()); root = undefined;
  await act(async () => { finish(file()); }); expect(host.textContent).toBe(''); expect(send).not.toHaveBeenCalled();
});
it('reports export failure without creating a download', async () => {
  await mount(); send.mockResolvedValueOnce({ success: false, error: 'private data' });
  await click('导出资料备份'); expect(host.textContent).toContain('导出失败'); expect(host.textContent).not.toContain('private data');
});
