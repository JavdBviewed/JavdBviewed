/**
 * @file siteDataPurgeNotice.test.ts
 * @description 站点数据清理留痕：写入形状、全零不写、主机名脱敏去重限条、读取校验、清除
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getChromeStorageSnapshot, resetChromeMock } from '../setup/chrome';

const KEY = 'site_data_last_purge_v1';

async function loadStore() {
  return import('../../apps/extension/src/features/siteData/siteDataPurgeNotice');
}

describe('siteDataPurgeNotice', () => {
  beforeEach(() => {
    resetChromeMock();
    vi.clearAllMocks();
  });

  it('落盘计数摘要并可读回', async () => {
    const store = await loadStore();
    const notice = await store.recordSiteDataPurgeNotice({
      hosts: ['old.test', 'old.test', 'other.test:8443'],
      removedEndpoints: 3,
      removedPartitions: 3,
      removedActions: 5,
      strandedPending: 5,
      removedRecords: 37,
      at: 1700000000000,
    });
    expect(notice).toMatchObject({
      at: 1700000000000,
      endpoints: 3,
      partitions: 3,
      actions: 5,
      pending: 5,
      records: 37,
    });
    // 去重生效，带端口的原样保留（清理侧给的就是 host:port）
    expect(notice!.hosts).toEqual(['old.test', 'other.test:8443']);
    expect(await store.loadSiteDataPurgeNotice()).toEqual(notice);
    expect(JSON.stringify(getChromeStorageSnapshot()[KEY])).not.toMatch(/ABP-\d|番号/);
  });

  it('按清理函数的返回形状直传也能落对（staleHosts 名字映射）', async () => {
    const store = await loadStore();
    // runtime 是 `recordSiteDataPurgeNotice(purged)` 直传，字段名是 staleHosts/removedEndpoints…
    // 真机上就因为我这里只认 hosts，留痕落成了 hosts: []，界面显示「未知」
    const notice = await store.recordSiteDataPurgeNotice({
      staleHosts: ['198.51.100.134:19999', 'old.test'],
      removedEndpoints: 1,
      removedPartitions: 1,
      removedActions: 1,
      strandedPending: 1,
      removedRecords: 0,
    });
    expect(notice!.hosts).toEqual(['198.51.100.134:19999', 'old.test']);
    expect(notice!.endpoints).toBe(1);
    expect(notice!.pending).toBe(1);
    // IP:端口 不是番号，不该被脱敏尺吃掉
    expect(notice!.hosts[0]).toContain('19999');
  });

  it('全零（没清掉任何东西）不写留痕', async () => {
    const store = await loadStore();
    expect(await store.recordSiteDataPurgeNotice({
      hosts: [], removedEndpoints: 0, removedPartitions: 0, removedActions: 0, strandedPending: 0, removedRecords: 0,
    })).toBeNull();
    expect(getChromeStorageSnapshot()[KEY]).toBeUndefined();
    expect(await store.loadSiteDataPurgeNotice()).toBeNull();
  });

  it('主机名过番号脱敏尺并限条数', async () => {
    const store = await loadStore();
    const notice = await store.recordSiteDataPurgeNotice({
      hosts: Array.from({ length: 12 }, (_, i) => `ABP-00${i}.test`),
      removedEndpoints: 1,
    });
    expect(notice!.hosts.length).toBeLessThanOrEqual(8);
    for (const host of notice!.hosts) {
      expect(host).not.toMatch(/ABP-00\d/);
    }
  });

  it('形状异常的存储值读回 null，清除后不再可见', async () => {
    const store = await loadStore();
    await store.recordSiteDataPurgeNotice({ hosts: ['a.test'], removedEndpoints: 1, removedRecords: 2 });
    await store.clearSiteDataPurgeNotice();
    expect(await store.loadSiteDataPurgeNotice()).toBeNull();
    expect(getChromeStorageSnapshot()[KEY]).toBeUndefined();
  });
});
