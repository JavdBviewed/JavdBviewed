/**
 * @file listBulkMagnetExtract.test.ts
 * @description 批量磁力提取（F6）测试：按番号分组、逐条复制/直链、全源失败空态与重试、复制磁链、附加动作与默认聚合入口。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MagnetResult, MagnetExternalSearchResult } from '../../apps/extension/src/features/magnets';
import { magnetSearchManager } from '../../apps/extension/src/features/magnets';
import { createBulkMagnetExtractMount } from '../../apps/extension/src/features/listEnhancement/bulkMagnetExtract';

function magnet(name: string, source: string, hash: string): MagnetResult {
  return {
    name,
    magnet: `magnet:?xt=urn:btih:${hash}`,
    size: '1.2GB',
    sizeBytes: 1288490188,
    date: '2026-12-01',
    source,
    hasSubtitle: false,
  };
}

function searchResult(results: MagnetResult[]): MagnetExternalSearchResult {
  return { discoveredCount: results.length, duplicateCount: 0, uniqueResults: results, sourceStates: {} };
}

describe('批量磁力提取（F6）', () => {
  beforeEach(() => {
    document.body.textContent = '';
  });

  it('结果按番号分组，逐条复制与直链', async () => {
    const copySpy = vi.fn().mockResolvedValue(true);
    const fetchSpy = vi.fn(async (code: string) => {
      if (code === 'SSIS-001') return [magnet('SSIS-001 1080P', 'Sukebei', 'a'.repeat(40))];
      if (code === 'SSIS-002') return [];
      return [magnet('FC2 720P', 'JAVBUS', 'b'.repeat(40))];
    });
    const mount = createBulkMagnetExtractMount({ fetchMagnets: fetchSpy, copyText: copySpy });
    await mount.extract(['SSIS-001', 'SSIS-002', 'FC2-001']);

    const drawer = document.querySelector<HTMLElement>('.jdb-bulk-magnet-drawer');
    expect(drawer).not.toBeNull();
    const codes = Array.from(drawer?.querySelectorAll<HTMLElement>('.jdb-bulk-magnet-group') ?? [])
      .map(group => group.dataset.code);
    expect(codes).toEqual(['SSIS-001', 'SSIS-002', 'FC2-001']);
    expect(drawer?.querySelector('.jdb-bulk-magnet-title')?.textContent).toBe('磁力结果（3 个番号 · 2 条）');

    // 逐条复制：复制按钮回传该条磁力链接
    drawer?.querySelector<HTMLElement>('.jdb-bulk-magnet-copy')?.click();
    await vi.waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith('magnet:?xt=urn:btih:' + 'a'.repeat(40));
    });

    // 直链：锚点 href 即磁力链接
    const link = drawer?.querySelector<HTMLAnchorElement>('.jdb-bulk-magnet-link');
    expect(link?.getAttribute('href')).toBe('magnet:?xt=urn:btih:' + 'a'.repeat(40));
    mount.dispose();
  });

  it('某番号全源失败：该组空态与重试，不阻塞其它组', async () => {
    let failCount = 0;
    const fetchSpy = vi.fn(async (code: string) => {
      if (code === 'SSIS-002') {
        failCount += 1;
        if (failCount === 1) throw new Error('网络异常');
        return [magnet('SSIS-002 重试成功', 'btdig', 'c'.repeat(40))];
      }
      return [magnet(`${code} 结果`, 'Sukebei', 'd'.repeat(40))];
    });
    const mount = createBulkMagnetExtractMount({ fetchMagnets: fetchSpy });
    await mount.extract(['SSIS-001', 'SSIS-002']);

    const group2 = document.querySelector<HTMLElement>('.jdb-bulk-magnet-group[data-code="SSIS-002"]');
    expect(group2?.querySelector('.jdb-bulk-magnet-empty')).not.toBeNull();
    expect(group2?.querySelector('.jdb-bulk-magnet-empty span')?.textContent).toContain('网络异常');
    // 其它组不受阻塞
    expect(document.querySelector('.jdb-bulk-magnet-group[data-code="SSIS-001"] .jdb-bulk-magnet-name')?.textContent)
      .toBe('SSIS-001 结果');

    // 重试：穿透退避（force=true）后填充（等重试组渲染完成再断言，避开 loading 态竞态）
    group2?.querySelector<HTMLElement>('.jdb-bulk-magnet-retry')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('.jdb-bulk-magnet-group[data-code="SSIS-002"] .jdb-bulk-magnet-name')?.textContent)
        .toBe('SSIS-002 重试成功');
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls[2]).toEqual(['SSIS-002', true]);
    mount.dispose();
  });

  it('复制磁链：换行拼接全部已提取磁力', async () => {
    const copySpy = vi.fn().mockResolvedValue(true);
    const fetchSpy = vi.fn(async (code: string) => {
      if (code === 'SSIS-001') return [magnet('A', 'Sukebei', 'a'.repeat(40))];
      return [magnet('B', 'btdig', 'b'.repeat(40))];
    });
    const mount = createBulkMagnetExtractMount({ fetchMagnets: fetchSpy, copyText: copySpy });
    await mount.extract(['SSIS-001', 'FC2-001']);
    await mount.copyAll();

    expect(copySpy).toHaveBeenCalledWith('magnet:?xt=urn:btih:' + 'a'.repeat(40) + '\nmagnet:?xt=urn:btih:' + 'b'.repeat(40));
    mount.dispose();
  });

  it('buildExtraActions：提取磁力 n（红底白字）、复制磁链与推送115', async () => {
    const fetchSpy = vi.fn(async () => [magnet('X', 'Sukebei', 'e'.repeat(40))]);
    const mount = createBulkMagnetExtractMount({ fetchMagnets: fetchSpy });
    const actions = mount.buildExtraActions();
    expect(actions.map(action => action.id)).toEqual(['jdb-bulk-extract-magnets', 'jdb-bulk-copy-magnets', 'jdb-bulk-push-115']);
    expect(actions[0].className).toBe('is-primary');
    expect(typeof actions[0].label === 'function' ? actions[0].label(['A', 'B']) : '').toBe('提取磁力 2');

    // 点击「提取磁力」即渲染抽屉
    actions[0].onClick({ codes: ['SSIS-001'], cards: [] });
    await vi.waitFor(() => {
      expect(document.querySelector('.jdb-bulk-magnet-drawer')).not.toBeNull();
    });
    expect(document.body.dataset.jdbBulkMagnetOpen).toBe('1');
    mount.dispose();
    expect(document.querySelector('.jdb-bulk-magnet-drawer')).toBeNull();
    expect(document.body.dataset.jdbBulkMagnetOpen).toBeUndefined();
  });

  it('缺省 fetcher 走 magnetSearchManager 聚合入口，重试以 manual 穿透', async () => {
    const managerSpy = vi.spyOn(magnetSearchManager, 'searchExternalSources');
    managerSpy.mockRejectedValueOnce(new Error('全源失败'));
    managerSpy.mockResolvedValueOnce(searchResult([magnet('重试结果', 'btdig', 'f'.repeat(40))]));

    const mount = createBulkMagnetExtractMount();
    await mount.extract(['SSIS-001']);
    expect(managerSpy).toHaveBeenCalledTimes(1);
    expect(managerSpy.mock.calls[0]).toEqual(['SSIS-001', {}]);

    // 空态 + 重试：manual 穿透退避与缓存（等重试组渲染完成再断言）
    document.querySelector<HTMLElement>('.jdb-bulk-magnet-retry')?.click();
    await vi.waitFor(() => {
      expect(document.querySelector('.jdb-bulk-magnet-group[data-code="SSIS-001"] .jdb-bulk-magnet-name')?.textContent)
        .toBe('重试结果');
    });
    expect(managerSpy).toHaveBeenCalledTimes(2);
    expect(managerSpy.mock.calls[1]).toEqual(['SSIS-001', { manual: true }]);
    mount.dispose();
  });

  it('批量推送115：每番号一条（首条成功磁链），完成汇总 toast', async () => {
    const notes: Array<[string, string]> = [];
    const pushSpy = vi.fn(async () => undefined);
    const fetchSpy = vi.fn(async (code: string) => {
      if (code === 'SSIS-002') return [];
      return [magnet(`${code} 1080P`, 'btdig', code === 'SSIS-001' ? 'a'.repeat(40) : 'b'.repeat(40))];
    });
    const mount = createBulkMagnetExtractMount({
      fetchMagnets: fetchSpy,
      is115Enabled: async () => true,
      push115: pushSpy,
      notify: (message: string, type?: string) => { notes.push([message, type ?? 'info']); },
    });
    await mount.extract(['SSIS-001', 'SSIS-002', 'FC2-001']);
    const pushAction = mount.buildExtraActions().find((action) => action.id === 'jdb-bulk-push-115');
    expect(pushAction?.label).toBe('推送115');
    await pushAction?.onClick({ codes: ['SSIS-001', 'SSIS-002', 'FC2-001'], cards: [] });
    await vi.waitFor(() => { expect(pushSpy).toHaveBeenCalledTimes(2); });
    expect(pushSpy.mock.calls[0][1]).toBe('SSIS-001');
    expect(pushSpy.mock.calls[0][2]).toBe(`magnet:?xt=urn:btih:${'a'.repeat(40)}`);
    expect(pushSpy.mock.calls[1][1]).toBe('FC2-001');
    expect(notes.some(([message, type]) => message === '115 推送完成：2 条成功' && type === 'success')).toBe(true);
    mount.dispose();
  });

  it('批量推送115：门控关闭仅提示不推送；无已提取磁力先给空态提示', async () => {
    const notes: string[] = [];
    const pushSpy = vi.fn(async () => undefined);
    // 门控例：先有一条成功磁链，entries 非空才会走到门控分支。
    const mount = createBulkMagnetExtractMount({
      fetchMagnets: async () => [magnet('SSIS-001 1080P', 'btdig', 'a'.repeat(40))],
      is115Enabled: async () => false,
      push115: pushSpy,
      notify: (message: string) => { notes.push(message); },
    });
    await mount.extract(['SSIS-001']);
    const pushAction = mount.buildExtraActions().find((action) => action.id === 'jdb-bulk-push-115');
    await pushAction?.onClick({ codes: ['SSIS-001'], cards: [] });
    await vi.waitFor(() => { expect(notes).toContain('115 网盘推送未启用，请检查 115 设置'); });
    expect(pushSpy).not.toHaveBeenCalled();

    notes.length = 0;
    const mount2 = createBulkMagnetExtractMount({
      fetchMagnets: async () => [],
      is115Enabled: async () => true,
      push115: pushSpy,
      notify: (message: string) => { notes.push(message); },
    });
    await mount2.extract(['SSIS-001']);
    // 动作闭包绑定各自挂载的 groups：空态例必须用 mount2 自己的动作。
    const pushAction2 = mount2.buildExtraActions().find((action) => action.id === 'jdb-bulk-push-115');
    await pushAction2?.onClick({ codes: ['SSIS-001'], cards: [] });
    await vi.waitFor(() => { expect(notes).toContain('暂无已提取磁力'); });
    expect(pushSpy).not.toHaveBeenCalled();
    mount.dispose();
    mount2.dispose();
  });

  it('未勾选番号时提取给出提示，不渲染抽屉', async () => {
    const notes: string[] = [];
    const mount = createBulkMagnetExtractMount({ notify: (message: string) => { notes.push(message); } });
    await mount.extract([]);
    expect(notes).toContain('请先勾选影片');
    expect(document.querySelector('.jdb-bulk-magnet-drawer')).toBeNull();
    mount.dispose();
  });
});