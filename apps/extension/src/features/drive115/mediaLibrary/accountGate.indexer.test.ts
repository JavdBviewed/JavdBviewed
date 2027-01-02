/**
 * @file accountGate.indexer.test.ts
 * @description 115 片库扫描接入账号闸门：J-01..J-10 索引器层用例
 * @module features/drive115/mediaLibrary
 */
import { describe, expect, it, vi } from 'vitest';
import { indexDrive115Roots } from './indexer';
import {
  createRateLimitController,
  isDrive115AccountLimitCode,
  isDrive115AccountLimitError,
  isDrive115GateBlockedResult,
  isLikelyRateLimitError,
  readDrive115GateBlockResult,
} from './rateLimit';
import { DRIVE115_INDEX_LIMITS, type Drive115LibraryIndexState } from './types';
import { selectEnabledDrive115LibraryEntries } from './visibility';

const T0 = 1_700_000_000_000;
const RETRY_AT = T0 + 60 * 60_000;
const COOLDOWN_MESSAGE = '115 账号访问达到上限（770004），已暂停请求，请稍后重试';

function gateBlockedFolder(overrides: Record<string, unknown> = {}) {
  return {
    success: false,
    gateBlocked: true,
    reason: '770004-cooldown',
    code: '770004-cooldown',
    retryAt: RETRY_AT,
    message: COOLDOWN_MESSAGE,
    ...overrides,
  };
}

const previousState: Drive115LibraryIndexState = {
  version: 1,
  updatedAt: 100,
  entries: [
    {
      key: 'old:1',
      code: 'OLD-001',
      title: 'OLD-001',
      folderCid: 'old',
      folderName: 'OLD-001',
      rootCid: 'root',
      videoFileId: '1',
      pickCode: 'p',
      fileName: 'OLD-001.mp4',
      fileSize: 1,
      updatedAt: 100,
    },
  ],
  stats: {
    roots: 1,
    foldersSeen: 1,
    indexed: 1,
    skipped: 0,
    unrecognized: 0,
    apiCalls: 1,
    truncatedFolders: 0,
  },
};

describe('115 扫描接入账号闸门 · J 组（索引器层）', () => {
  it('[J-01] 扫描中命中 770004：立即停止后续目录、保留队列断点且不重试', async () => {
    const calls: string[] = [];
    const sleep = vi.fn(async () => {});
    const result = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async ({ cid }) => {
        calls.push(cid);
        if (cid === 'root') {
          return {
            success: true,
            data: [
              { fc: '0', cid: 'f1', fn: 'SSIS-001' },
              { fc: '0', cid: 'f2', fn: 'SSIS-002' },
            ],
          };
        }
        return gateBlockedFolder();
      },
      sleep,
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      maxListRetries: 3,
      retryBaseMs: 100,
      now: () => T0,
    });

    expect(calls).toEqual(['root', 'f1']);
    expect(sleep).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.resumable).toBe(true);
    expect(result.gateBlocked).toBe(true);
    expect(result.gateReason).toBe('770004-cooldown');
    expect(result.message).toContain('770004');
    expect(result.state.lastError).toContain('770004');
    expect(result.checkpoint?.pendingQueue.map((item) => item.cid)).toEqual(['f1', 'f2']);
    expect(result.checkpoint?.resumeAt).toBe(RETRY_AT);
    expect(result.retryAt).toBe(RETRY_AT);
    expect(result.report?.skipped.some((skip) => skip.reason === 'list_failed')).toBe(false);
  });

  it('[J-02] 根目录分页阶段命中 770004：保存 offset/已发现队列，不丢上一份索引', async () => {
    const firstPage = Array.from({ length: DRIVE115_INDEX_LIMITS.pageLimit }, (_, index) => ({
      fc: '0',
      cid: `folder-${index}`,
      fn: `SSIS-${index}`,
    }));
    const offsets: number[] = [];
    const result = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      previous: previousState,
      listFiles: async ({ cid, offset = 0 }) => {
        if (cid !== 'root') return { success: true, data: [] };
        offsets.push(offset);
        if (offset === 0) return { success: true, data: firstPage };
        return gateBlockedFolder();
      },
      sleep: async () => {},
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      maxListRetries: 3,
      now: () => T0,
    });

    expect(offsets).toEqual([0, DRIVE115_INDEX_LIMITS.pageLimit]);
    expect(result.success).toBe(false);
    expect(result.resumable).toBe(true);
    expect(result.keptPrevious).toBe(true);
    expect(result.state.entries.map((entry) => entry.code)).toEqual(['OLD-001']);
    expect(result.checkpoint).toMatchObject({
      rootListingComplete: false,
      nextRootOffset: DRIVE115_INDEX_LIMITS.pageLimit,
      rootCids: ['root'],
    });
    expect(result.checkpoint?.pendingQueue).toHaveLength(DRIVE115_INDEX_LIMITS.pageLimit);
    expect(result.checkpoint?.pendingQueue[0]?.cid).toBe('folder-0');
    expect(result.checkpoint?.resumeAt).toBe(RETRY_AT);
  });

  it('[J-02] 根目录首屏即被闸门拒绝：也生成可分页续跑的断点（空队列 + 未完成分页）', async () => {
    let calls = 0;
    const result = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async () => {
        calls += 1;
        return gateBlockedFolder();
      },
      sleep: async () => {},
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      now: () => T0,
    });

    expect(calls).toBe(1);
    expect(result.gateBlocked).toBe(true);
    expect(result.resumable).toBe(true);
    expect(result.checkpoint).toMatchObject({
      rootCids: ['root'],
      rootListingComplete: false,
      nextRootOffset: 0,
      pendingQueue: [],
      resumeAt: RETRY_AT,
    });
  });

  it('[J-04] 闸门拒绝不进入重试循环、不记普通 list_failed、不触发本地熔断', async () => {
    const calls: string[] = [];
    const sleep = vi.fn(async () => {});
    const result = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async ({ cid }) => {
        calls.push(cid);
        if (cid === 'root') {
          return { success: true, data: [{ fc: '0', cid: 'f1', fn: 'SSIS-001' }] };
        }
        return gateBlockedFolder();
      },
      sleep,
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      circuitBreakerThreshold: 1,
      maxListRetries: 3,
      retryBaseMs: 100,
      now: () => T0,
    });

    expect(calls).toEqual(['root', 'f1']);
    expect(sleep).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.gateBlocked).toBe(true);
    expect(result.message).toContain('索引已暂停');
    expect(result.message).not.toContain('熔断');
    expect(result.message).not.toContain('连续限流');
    expect(result.report?.skipped).toEqual([]);
    expect(result.report?.skipReasonCounts.list_failed).toBeUndefined();
  });

  it('[J-04/J-09] 数字/字符串 770004 与 raw.code=770004 都识别为账号冷却，走闸门停止而非普通失败', async () => {
    const numeric = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async ({ cid }) => {
        if (cid === 'root') {
          return { success: true, data: [{ fc: '0', cid: 'f1', fn: 'SSIS-001' }] };
        }
        return { success: false, code: 770004, message: COOLDOWN_MESSAGE };
      },
      sleep: async () => {},
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      maxListRetries: 3,
      now: () => T0,
    });
    expect(numeric.gateBlocked).toBe(true);
    expect(numeric.gateReason).toBe('770004-cooldown');
    expect(numeric.report?.skipped).toEqual([]);

    const rawOnly = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async ({ cid }) => {
        if (cid === 'root') {
          return { success: true, data: [{ fc: '0', cid: 'f1', fn: 'SSIS-001' }] };
        }
        return {
          success: false,
          message: COOLDOWN_MESSAGE,
          raw: { code: '770004' },
        } as never;
      },
      sleep: async () => {},
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      maxListRetries: 3,
      now: () => T0,
    });
    expect(rawOnly.gateBlocked).toBe(true);
    expect(rawOnly.gateReason).toBe('770004-cooldown');
    expect(rawOnly.report?.skipped).toEqual([]);
  });

  it('[J-05] 冷却到期后从 checkpoint 续扫：不重列根目录、不重复已完成目录', async () => {
    const first = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async ({ cid }) => {
        if (cid === 'root') {
          return {
            success: true,
            data: [
              { fc: '0', cid: 'f1', fn: 'SSIS-001' },
              { fc: '0', cid: 'f2', fn: 'SSIS-002' },
            ],
          };
        }
        return gateBlockedFolder();
      },
      sleep: async () => {},
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      now: () => T0,
    });
    expect(first.checkpoint).toBeDefined();

    const calls: string[] = [];
    const resumed = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      previous: first.state,
      checkpoint: first.checkpoint,
      listFiles: async ({ cid }) => {
        calls.push(cid);
        if (cid === 'root') throw new Error('恢复扫描不应重列根目录');
        const code = cid === 'f1' ? 'SSIS-001' : 'SSIS-002';
        return {
          success: true,
          data: [{ fc: '1', fid: `${cid}-v`, fn: `${code}.mp4`, fs: 10, pc: `${cid}-pc` }],
        };
      },
      sleep: async () => {},
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      now: () => RETRY_AT + 1,
    });

    expect(calls).toEqual(['f1', 'f2']);
    expect(resumed.success).toBe(true);
    expect(resumed.checkpoint).toBeUndefined();
    expect(resumed.state.entries.map((entry) => entry.code).sort()).toEqual(['SSIS-001', 'SSIS-002']);
  });

  it('[J-07] 429/5xx 仍按既有退避重试，不升级为账号冷却', async () => {
    for (const failure of [
      { code: 429, message: '请求过于频繁，请稍后再试' },
      { code: 503, message: '文件列表网络错误: 503 Service Unavailable' },
    ]) {
      const sleeps: number[] = [];
      let folderAttempts = 0;
      const result = await indexDrive115Roots({
        roots: [{ cid: 'root', enabled: true }],
        listFiles: async ({ cid }) => {
          if (cid === 'root') {
            return { success: true, data: [{ fc: '0', cid: 'movie', fn: 'SSIS-777' }] };
          }
          folderAttempts += 1;
          if (folderAttempts < 3) return { success: false, ...failure };
          return {
            success: true,
            data: [{ fc: '1', fid: 'v1', fn: 'SSIS-777.mp4', fs: 10, pc: 'pick-video' }],
          };
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        maxListRetries: 2,
        retryBaseMs: 100,
        rootIntervalMs: 0,
        folderIntervalMs: 0,
        now: () => T0,
      });

      expect(result.success).toBe(true);
      expect(result.gateBlocked).toBeUndefined();
      expect(result.state.entries.map((entry) => entry.code)).toEqual(['SSIS-777']);
      expect(folderAttempts).toBe(3);
      expect(sleeps).toEqual([100, 200]);
    }
  });

  it('[J-07] 闸门桶退避（429 后的 bucket-backoff）立即停止本轮，不继续重试', async () => {
    const calls: string[] = [];
    const sleeps: number[] = [];
    const retryAt = T0 + 60_000;
    const result = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async ({ cid }) => {
        calls.push(cid);
        if (cid === 'root') {
          return { success: true, data: [{ fc: '0', cid: 'movie', fn: 'SSIS-888' }] };
        }
        return {
          success: false,
          gateBlocked: true,
          reason: 'bucket-backoff',
          code: 'bucket-backoff',
          retryAt,
          message: '115 接口暂时受限，请稍后重试',
        };
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      maxListRetries: 3,
      retryBaseMs: 100,
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      now: () => T0,
    });

    expect(calls).toEqual(['root', 'movie']);
    expect(sleeps).toEqual([]);
    expect(result.gateBlocked).toBe(true);
    expect(result.gateReason).toBe('bucket-backoff');
    expect(result.resumable).toBe(true);
    expect(result.checkpoint?.resumeAt).toBe(retryAt);
    expect(result.report?.skipped).toEqual([]);
  });

  it('[J-08] 默认扫描节拍来自 media-scan 桶配置（5000ms/2000 次/天），可用 gateConfig 覆盖', async () => {
    expect(DRIVE115_INDEX_LIMITS.rootIntervalMs).toBe(5000);
    expect(DRIVE115_INDEX_LIMITS.folderIntervalMs).toBe(5000);
    expect(DRIVE115_INDEX_LIMITS.mediaScanDayBudget).toBe(2000);

    let fakeNow = T0;
    const sleeps: number[] = [];
    const controller = createRateLimitController({
      sleep: async (ms) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
      now: () => fakeNow,
    });
    await controller.beforeRootCall();
    await controller.beforeFolderCall();
    expect(sleeps).toEqual([5000]);

    const customSleeps: number[] = [];
    let customNow = T0;
    const custom = createRateLimitController({
      gateConfig: { buckets: { 'media-scan': { minIntervalMs: 7000, dayBudget: 500 } } },
      sleep: async (ms) => {
        customSleeps.push(ms);
        customNow += ms;
      },
      now: () => customNow,
    });
    await custom.beforeRootCall();
    await custom.beforeFolderCall();
    expect(customSleeps).toEqual([7000]);
  });

  it('[J-08] indexer 默认也按 media-scan 桶节拍等待，不传 250/400ms 裸间隔', async () => {
    const sleeps: number[] = [];
    let fakeNow = T0;
    const result = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async ({ cid }) => {
        if (cid === 'root') {
          return { success: true, data: [{ fc: '0', cid: 'f1', fn: 'SSIS-001' }] };
        }
        return {
          success: true,
          data: [{ fc: '1', fid: 'v1', fn: 'SSIS-001.mp4', fs: 10, pc: 'p1' }],
        };
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
      now: () => fakeNow,
    });

    expect(result.success).toBe(true);
    expect(sleeps).toEqual([5000]);

    const customSleeps: number[] = [];
    let customNow = T0;
    const custom = await indexDrive115Roots({
      roots: [{ cid: 'root', enabled: true }],
      listFiles: async ({ cid }) => {
        if (cid === 'root') {
          return { success: true, data: [{ fc: '0', cid: 'f1', fn: 'SSIS-002' }] };
        }
        return {
          success: true,
          data: [{ fc: '1', fid: 'v2', fn: 'SSIS-002.mp4', fs: 10, pc: 'p2' }],
        };
      },
      gateConfig: { buckets: { 'media-scan': { minIntervalMs: 7000, dayBudget: 500 } } },
      sleep: async (ms) => {
        customSleeps.push(ms);
        customNow += ms;
      },
      now: () => customNow,
    });
    expect(custom.success).toBe(true);
    expect(customSleeps).toEqual([7000]);
  });

  it('[J-09] rateLimit 识别 770004 但不把它当作桶级限流，40140117/429 行为保持', () => {
    expect(isDrive115AccountLimitCode(770004)).toBe(true);
    expect(isDrive115AccountLimitCode('770004')).toBe(true);
    expect(isDrive115AccountLimitCode('770004-cooldown')).toBe(true);
    expect(isDrive115AccountLimitCode(429)).toBe(false);
    expect(isDrive115AccountLimitError(COOLDOWN_MESSAGE)).toBe(true);
    expect(isDrive115AccountLimitError('', 770004)).toBe(true);

    expect(isLikelyRateLimitError(COOLDOWN_MESSAGE, 770004)).toBe(false);
    expect(isLikelyRateLimitError('达到访问上限 770004')).toBe(false);
    expect(isLikelyRateLimitError('请求过于频繁')).toBe(true);
    expect(isLikelyRateLimitError('HTTP 429')).toBe(true);
    expect(isLikelyRateLimitError('', 40140117)).toBe(true);
    expect(isLikelyRateLimitError('', 429)).toBe(true);
    expect(isLikelyRateLimitError('network error')).toBe(false);

    expect(readDrive115GateBlockResult(gateBlockedFolder({ retryAt: T0 + 5000 }))).toMatchObject({
      reason: '770004-cooldown',
      retryAt: T0 + 5000,
    });
    expect(isDrive115GateBlockedResult({ success: false, code: 429, message: '请求过于频繁' })).toBe(false);
    expect(isDrive115GateBlockedResult({ success: false, code: 503, message: '5xx' })).toBe(false);
    expect(readDrive115GateBlockResult({ success: true, data: [] })).toBeNull();
  });

  it('[J-10] 闸门中断仍产出报告/目录清单（已处理目录保留），停用根目录过滤不变', async () => {
    const result = await indexDrive115Roots({
      roots: [
        { cid: 'root', enabled: true },
        { cid: 'disabled-root', enabled: false },
      ],
      listFiles: async ({ cid }) => {
        if (cid === 'root') {
          return {
            success: true,
            data: [
              { fc: '0', cid: 'f1', fn: 'SSIS-001' },
              { fc: '0', cid: 'f2', fn: 'SSIS-002' },
            ],
          };
        }
        if (cid === 'f1') {
          return {
            success: true,
            data: [{ fc: '1', fid: 'v1', fn: 'SSIS-001.mp4', fs: 10, pc: 'p1' }],
          };
        }
        return gateBlockedFolder();
      },
      sleep: async () => {},
      rootIntervalMs: 0,
      folderIntervalMs: 0,
      now: () => T0,
    });

    expect(result.success).toBe(false);
    expect(result.partialMerged).toBe(true);
    expect(result.partialIndexed).toBe(1);
    expect(result.report?.indexedTotal).toBe(1);
    expect(result.report?.indexed.map((item) => item.code)).toEqual(['SSIS-001']);
    expect(result.report?.error).toContain('770004');
    expect(result.report?.skipped).toEqual([]);
    expect(result.manifest?.items.find((item) => item.cid === 'f1')?.status).toBe('processed');
    expect(result.manifest?.items.find((item) => item.cid === 'f2')?.status).toBe('pending');
    expect(result.manifest?.rootCids).toEqual(['root']);
    expect(result.state.entries.map((entry) => entry.code)).toEqual(['SSIS-001']);

    const visible = selectEnabledDrive115LibraryEntries(result.state.entries, {
      drive115: {
        enabled: true,
        mediaLibraryRoots: [
          { cid: 'root', enabled: true },
          { cid: 'disabled-root', enabled: false },
        ],
      },
    });
    expect(visible.map((entry) => entry.code)).toEqual(['SSIS-001']);
  });
});
