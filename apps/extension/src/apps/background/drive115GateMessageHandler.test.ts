import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Drive115GateMessageResponse,
  Drive115GateReportResponse,
  Drive115GateReserveResponse,
  Drive115GateStatusView,
} from '../../features/drive115/gate/gateProtocol';

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  reserve: vi.fn(),
  report: vi.fn(),
  status: vi.fn(),
  merge: vi.fn(),
}));

vi.mock('../../utils/storage', () => ({ getSettings: mocks.getSettings }));
vi.mock('../../features/drive115/gate/backgroundGateService', () => ({
  getDrive115GateService: () => ({
    reserve: mocks.reserve,
    report: mocks.report,
    status: mocks.status,
    merge: mocks.merge,
  }),
}));

import { handleDrive115GateMessage } from './drive115GateMessageHandler';

const STATUS_VIEW: Drive115GateStatusView = {
  accountKey: 'appA:42',
  cooldownUntil: 0,
  cooldownStreak: 0,
  cooldownReason: '',
  cooldownRemainingMs: 0,
  isCoolingDown: false,
  isHalfOpen: false,
  probeInFlightUntil: 0,
  probeInFlightRemainingMs: 0,
  updatedAt: 0,
  now: 1000,
  buckets: {},
};

const RESERVE_OK: Drive115GateReserveResponse = {
  success: true,
  decision: {
    allowed: true,
    reason: 'allowed',
    retryAt: 0,
    now: 1000,
    accountKey: 'appA:42',
    bucket: 'file-ops',
    leaseId: 'gl-1',
    nextAllowedAt: 1500,
    cooldownUntil: 0,
    cooldownStreak: 0,
    probe: false,
    source: 'local',
  },
};

const REPORT_OK: Drive115GateReportResponse = {
  success: true,
  decision: {
    accepted: true,
    applied: true,
    idempotent: false,
    outcomeKind: 'success',
    now: 1000,
    accountKey: 'appA:42',
    bucket: 'file-ops',
    status: STATUS_VIEW,
    source: 'local',
  },
};

function expectResponse(result: Drive115GateMessageResponse): {
  success: boolean;
  error?: string;
  reason?: string;
} {
  return result as { success: boolean; error?: string; reason?: string };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSettings.mockResolvedValue({
    drive115: { v2ClientId: 'appA', v2UserInfo: { user_id: 42 } },
  });
  mocks.reserve.mockResolvedValue(RESERVE_OK);
  mocks.report.mockResolvedValue(REPORT_OK);
  mocks.status.mockResolvedValue({ success: true, status: STATUS_VIEW });
  mocks.merge.mockResolvedValue({ success: true, status: STATUS_VIEW });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DRIVE115_GATE_RESERVE 消息', () => {
  it('显式 accountKey：直接使用并透传 bucket/client，不读设置', async () => {
    const response = await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_RESERVE',
      accountKey: 'appA:42',
      bucket: 'file-ops',
      client: ' dashboard ',
    });
    expect(response).toEqual(RESERVE_OK);
    expect(mocks.reserve).toHaveBeenCalledWith({
      accountKey: 'appA:42',
      bucket: 'file-ops',
      client: 'dashboard',
    });
    expect(mocks.getSettings).not.toHaveBeenCalled();
  });

  it('缺省 accountKey：按当前 settings.drive115 解析为 appId:uid', async () => {
    await handleDrive115GateMessage({ type: 'DRIVE115_GATE_RESERVE', bucket: 'media-scan' });
    expect(mocks.getSettings).toHaveBeenCalledTimes(1);
    expect(mocks.reserve).toHaveBeenCalledWith({
      accountKey: 'appA:42',
      bucket: 'media-scan',
      client: undefined,
    });
  });

  it('设置里取不到 uid：使用本地占位键 appId:unknown', async () => {
    mocks.getSettings.mockResolvedValue({ drive115: { v2ClientId: 'appA', v2UserInfo: { user_id: 0 } } });
    await handleDrive115GateMessage({ type: 'DRIVE115_GATE_RESERVE', bucket: 'file-ops' });
    expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ accountKey: 'appA:unknown' }));
  });

  it('非法 bucket 直接拒绝且不调用单例', async () => {
    const response = expectResponse(await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_RESERVE',
      accountKey: 'appA:42',
      bucket: 'not-a-bucket',
    }));
    expect(response.success).toBe(false);
    expect(response.error).toBe('无效的 115 接口桶');
    expect(response.reason).toBe('invalid-bucket');
    expect(mocks.reserve).not.toHaveBeenCalled();
  });

  it('非法 accountKey（uid=0 / 多冒号）直接拒绝', async () => {
    for (const bad of ['app:0', 'app:1:2', '  ', 123]) {
      const response = expectResponse(await handleDrive115GateMessage({
        type: 'DRIVE115_GATE_RESERVE',
        accountKey: bad,
        bucket: 'file-ops',
      }));
      expect(response.success).toBe(false);
      expect(response.reason).toBe('invalid-account');
    }
    expect(mocks.reserve).not.toHaveBeenCalled();
  });

  it('读取设置失败：返回可读错误，不放行也不调用单例', async () => {
    mocks.getSettings.mockRejectedValue(new Error('storage read exploded'));
    const response = expectResponse(await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_RESERVE',
      bucket: 'file-ops',
    }));
    expect(response.success).toBe(false);
    expect(response.error).toBe('读取 115 账号设置失败，无法处理请求闸门消息');
    expect(response.reason).toBe('invalid-account');
    expect(mocks.reserve).not.toHaveBeenCalled();
  });
});

describe('DRIVE115_GATE_REPORT 消息', () => {
  it('有效 report：参数透传给单例（code 保留字符串形式），返回单例响应', async () => {
    const response = await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_REPORT',
      accountKey: 'appA:42',
      bucket: 'file-ops',
      leaseId: 'gl-1',
      ok: false,
      httpStatus: 200,
      code: '770004',
      client: 'content-script',
    });
    expect(response).toEqual(REPORT_OK);
    expect(mocks.report).toHaveBeenCalledWith({
      accountKey: 'appA:42',
      bucket: 'file-ops',
      leaseId: 'gl-1',
      ok: false,
      httpStatus: 200,
      code: '770004',
      kind: undefined,
      client: 'content-script',
    });
  });

  it('kind 与数字 code 透传；缺省 accountKey 走设置解析', async () => {
    await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_REPORT',
      bucket: 'download-playback',
      leaseId: 'gl-2',
      ok: false,
      httpStatus: 429,
      code: 429,
      kind: 'rate-limited',
    });
    expect(mocks.report).toHaveBeenCalledWith({
      accountKey: 'appA:42',
      bucket: 'download-playback',
      leaseId: 'gl-2',
      ok: false,
      httpStatus: 429,
      code: 429,
      kind: 'rate-limited',
      client: undefined,
    });
  });

  it.each([
    [{ leaseId: '', ok: true }, 'invalid-lease'],
    [{ leaseId: 'gl-1', ok: 'yes' }, 'invalid-outcome'],
    [{ leaseId: 'gl-1', ok: true, httpStatus: '200' }, 'invalid-outcome'],
    [{ leaseId: 'gl-1', ok: true, code: 'abc' }, 'invalid-outcome'],
    [{ leaseId: 'gl-1', ok: true, code: {} }, 'invalid-outcome'],
    [{ leaseId: 'gl-1', ok: true, kind: 'unknown-kind' }, 'invalid-outcome'],
  ])('参数非法直接拒绝且不调用单例（%o）', async (patch, reason) => {
    const response = expectResponse(await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_REPORT',
      accountKey: 'appA:42',
      bucket: 'file-ops',
      ...patch,
    }));
    expect(response.success).toBe(false);
    expect(response.reason).toBe(reason);
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it('非法 bucket 直接拒绝', async () => {
    const response = expectResponse(await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_REPORT',
      accountKey: 'appA:42',
      bucket: 'bogus',
      leaseId: 'gl-1',
      ok: true,
    }));
    expect(response.success).toBe(false);
    expect(response.reason).toBe('invalid-bucket');
    expect(mocks.report).not.toHaveBeenCalled();
  });
});

describe('DRIVE115_GATE_STATUS / MERGE 消息', () => {
  it('STATUS 缺省 accountKey 用设置解析；显式 accountKey 不读设置', async () => {
    const fromSettings = await handleDrive115GateMessage({ type: 'DRIVE115_GATE_STATUS' });
    expect(fromSettings).toEqual({ success: true, status: STATUS_VIEW });
    expect(mocks.status).toHaveBeenCalledWith({ accountKey: 'appA:42' });

    mocks.getSettings.mockClear();
    await handleDrive115GateMessage({ type: 'DRIVE115_GATE_STATUS', accountKey: 'appB:7' });
    expect(mocks.getSettings).not.toHaveBeenCalled();
    expect(mocks.status).toHaveBeenCalledWith({ accountKey: 'appB:7' });
  });

  it('STATUS 非法 accountKey 返回错误', async () => {
    const response = expectResponse(await handleDrive115GateMessage({ type: 'DRIVE115_GATE_STATUS', accountKey: 'app:0' }));
    expect(response.success).toBe(false);
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it('MERGE 清洗快照后传给单例（丢弃未知桶/未知字段）', async () => {
    const response = await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_MERGE',
      accountKey: 'appA:42',
      state: {
        cooldownUntil: 5000,
        cooldownStreak: 2,
        cooldownReason: '770004',
        buckets: {
          'file-ops': { retryAt: 5000, dayUsed: 2, evil: 'x' },
          'unknown-bucket': { retryAt: 1 },
        },
        extra: 'ignored',
      },
      client: 'dashboard',
    });
    expect(response).toEqual({ success: true, status: STATUS_VIEW });
    expect(mocks.merge).toHaveBeenCalledWith({
      accountKey: 'appA:42',
      state: {
        cooldownUntil: 5000,
        cooldownStreak: 2,
        cooldownReason: '770004',
        buckets: { 'file-ops': { retryAt: 5000, dayUsed: 2 } },
      },
      client: 'dashboard',
    });
  });

  it('MERGE 非法快照返回可读错误且不调用单例', async () => {
    for (const state of [undefined, 'bad', 123, { buckets: 'bad' }, { cooldownUntil: -1, buckets: [1] }]) {
      const response = expectResponse(await handleDrive115GateMessage({
        type: 'DRIVE115_GATE_MERGE',
        accountKey: 'appA:42',
        state,
      }));
      expect(response.success).toBe(false);
      expect(response.error).toBe('无效的闸门状态快照');
    }
    expect(mocks.merge).not.toHaveBeenCalled();
  });
});

describe('异常与未知消息', () => {
  it('未知 DRIVE115_GATE_* 类型返回可读错误', async () => {
    const response = expectResponse(await handleDrive115GateMessage({ type: 'DRIVE115_GATE_UNKNOWN' }));
    expect(response.success).toBe(false);
    expect(response.error).toBe('未知的 115 请求闸门消息类型');
    expect(mocks.reserve).not.toHaveBeenCalled();
  });

  it('其它扩展 id 的发送方被拒绝，同扩展 id 放行', async () => {
    vi.stubGlobal('chrome', { runtime: { id: 'my-ext' } });
    const rejected = expectResponse(await handleDrive115GateMessage(
      { type: 'DRIVE115_GATE_STATUS', accountKey: 'appA:42' },
      { id: 'other-ext' },
    ));
    expect(rejected.success).toBe(false);
    expect(rejected.error).toBe('无权访问 115 请求闸门消息');
    expect(mocks.status).not.toHaveBeenCalled();

    await handleDrive115GateMessage({ type: 'DRIVE115_GATE_STATUS', accountKey: 'appA:42' }, { id: 'my-ext' });
    expect(mocks.status).toHaveBeenCalledWith({ accountKey: 'appA:42' });
  });

  it('单例抛错时返回通用错误，不泄露内部信息', async () => {
    mocks.reserve.mockRejectedValueOnce(new Error('sensitive internal storage detail'));
    const response = expectResponse(await handleDrive115GateMessage({
      type: 'DRIVE115_GATE_RESERVE',
      accountKey: 'appA:42',
      bucket: 'file-ops',
    }));
    expect(response.success).toBe(false);
    expect(response.error).toBe('处理 115 请求闸门消息失败，请稍后重试');
    expect(JSON.stringify(response)).not.toContain('sensitive');
  });
});

describe('miscMessageRouter 注册', () => {
  it('在现有路由监听中按 DRIVE115_GATE_ 前缀注册（先于既有 switch 分支）', () => {
    const routerPath = fileURLToPath(new URL('./miscMessageRouter.ts', import.meta.url));
    const source = readFileSync(routerPath, 'utf8');
    expect(source).toContain("import { handleDrive115GateMessage } from './drive115GateMessageHandler';");
    expect(source).toContain("message.type.startsWith('DRIVE115_GATE_')");
    expect(source).toContain('handleDrive115GateMessage(message, sender)');
    const gateBranchIndex = source.indexOf("message.type.startsWith('DRIVE115_GATE_')");
    const crosslineBranchIndex = source.indexOf("message.type.startsWith('JAVDB_CROSSLINE_PAGE:')");
    expect(gateBranchIndex).toBeGreaterThan(-1);
    expect(crosslineBranchIndex).toBeGreaterThan(-1);
    expect(gateBranchIndex).toBeLessThan(crosslineBranchIndex);
  });
});
