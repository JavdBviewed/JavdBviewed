/**
 * @file drive115GateMessageHandler.ts
 * @description 115 账号级请求闸门的后台消息处理器：DRIVE115_GATE_RESERVE / REPORT / STATUS / MERGE
 * @module apps/background
 *
 * 消息体校验与账号解析都在这里完成：
 * - accountKey 缺省时按当前 settings.drive115 解析（与 E2/E3/E4 同一规则 appId:uid；缺 uid 用本地占位键）
 * - accountKey 显式提供时校验格式（允许 appId:unknown 本地占位键；报告/状态不比对当前设置，避免账号切换把在途请求记错）
 * - 参数非法直接返回 success:false（不调用单例、不写状态）
 * 响应统一为 gateProtocol 的 Drive115Gate*Response 形状；未知 DRIVE115_GATE_* 类型返回可读错误。
 */

import { getSettings } from '../../utils/storage';
import {
  DRIVE115_GATE_MESSAGE,
  isDrive115GateBucketId,
  isDrive115GateMessageType,
  isDrive115GateOutcomeKind,
  isValidDrive115AccountKey,
  normalizeDrive115Code,
  parseDrive115AccountKey,
  resolveDrive115AccountKeyFromSettings,
  sanitizeDrive115GateMergeSnapshot,
  type Drive115GateMessageResponse,
  type Drive115GateOutcomeKind,
} from '../../features/drive115/gate/gateProtocol';
import { getDrive115GateService } from '../../features/drive115/gate/backgroundGateService';

type AccountKeyResolution =
  | { ok: true; accountKey: string }
  | { ok: false; error: string };

async function resolveMessageAccountKey(rawAccountKey: unknown): Promise<AccountKeyResolution> {
  if (rawAccountKey !== undefined && rawAccountKey !== null && rawAccountKey !== '') {
    if (typeof rawAccountKey !== 'string') return { ok: false, error: '无效的 115 账号标识' };
    const parsed = parseDrive115AccountKey(rawAccountKey);
    if (!parsed) return { ok: false, error: '无效的 115 账号标识' };
    return { ok: true, accountKey: parsed.accountKey };
  }
  try {
    const settings = await getSettings();
    const info = resolveDrive115AccountKeyFromSettings(settings);
    if (!isValidDrive115AccountKey(info.accountKey)) {
      return { ok: false, error: '当前 115 账号配置无效，无法处理请求闸门消息' };
    }
    return { ok: true, accountKey: info.accountKey };
  } catch {
    return { ok: false, error: '读取 115 账号设置失败，无法处理请求闸门消息' };
  }
}

function normalizeClientLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, 64);
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? '未知错误');
}

/**
 * 每次消息入口确保 Cloud 端口与当前连接状态一致（登录/登出/切换账号后无需等 bootstrap）。
 * 没有 chrome.storage 的测试/非扩展环境直接跳过；任何失败都保持本地闸门。
 */
async function ensureCloudGatePort(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  try {
    const module = await import('../../features/drive115/gate/cloudGateSync');
    await module.ensureDrive115GateCloudPort();
  } catch {
    // Cloud 端口注入失败不影响本地闸门
  }
}

/**
 * 处理一条 DRIVE115_GATE_* 消息；保证不向调用方抛出（runtime 消息通道必须拿到可读响应）。
 * sender 由 chrome.runtime 监听器传入：同扩展的页面/内容脚本 sender.id === chrome.runtime.id；
 * 若出现其它扩展 id（声明了 externally_connectable 时）直接拒绝，不触碰闸门状态。
 */
export async function handleDrive115GateMessage(
  message: Record<string, unknown>,
  sender?: { id?: string },
): Promise<Drive115GateMessageResponse> {
  if (!message || typeof message !== 'object' || !isDrive115GateMessageType(message.type)) {
    return { success: false, error: '未知的 115 请求闸门消息类型' };
  }
  if (sender && typeof sender.id === 'string' && sender.id) {
    const runtimeId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;
    if (runtimeId && sender.id !== runtimeId) {
      return { success: false, error: '无权访问 115 请求闸门消息' };
    }
  }
  await ensureCloudGatePort();
  const service = getDrive115GateService();
  try {
    switch (message.type) {
      case DRIVE115_GATE_MESSAGE.RESERVE: {
        if (!isDrive115GateBucketId(message.bucket)) {
          return { success: false, error: '无效的 115 接口桶', reason: 'invalid-bucket' };
        }
        const account = await resolveMessageAccountKey(message.accountKey);
        if (!account.ok) return { success: false, error: account.error, reason: 'invalid-account' };
        return await service.reserve({
          accountKey: account.accountKey,
          bucket: message.bucket,
          client: normalizeClientLabel(message.client),
        });
      }
      case DRIVE115_GATE_MESSAGE.REPORT: {
        if (!isDrive115GateBucketId(message.bucket)) {
          return { success: false, error: '无效的 115 接口桶', reason: 'invalid-bucket' };
        }
        if (typeof message.leaseId !== 'string' || !message.leaseId.trim()) {
          return { success: false, error: '缺少请求许可标识', reason: 'invalid-lease' };
        }
        if (typeof message.ok !== 'boolean') {
          return { success: false, error: '缺少请求结果标识（ok 必须为布尔值）', reason: 'invalid-outcome' };
        }
        let httpStatus: number | undefined;
        if (message.httpStatus !== undefined) {
          if (typeof message.httpStatus !== 'number' || !Number.isFinite(message.httpStatus)) {
            return { success: false, error: '无效的 HTTP 状态码', reason: 'invalid-outcome' };
          }
          httpStatus = message.httpStatus;
        }
        let code: number | string | null | undefined;
        if (message.code !== undefined && message.code !== null) {
          if (normalizeDrive115Code(message.code) === '' || (typeof message.code !== 'number' && typeof message.code !== 'string')) {
            return { success: false, error: '无效的 115 业务码', reason: 'invalid-outcome' };
          }
          code = message.code;
        }
        let kind: Drive115GateOutcomeKind | undefined;
        if (message.kind !== undefined) {
          if (!isDrive115GateOutcomeKind(message.kind)) {
            return { success: false, error: '无效的请求结果分类', reason: 'invalid-outcome' };
          }
          kind = message.kind;
        }
        const account = await resolveMessageAccountKey(message.accountKey);
        if (!account.ok) return { success: false, error: account.error, reason: 'invalid-account' };
        return await service.report({
          accountKey: account.accountKey,
          bucket: message.bucket,
          leaseId: message.leaseId,
          ok: message.ok,
          httpStatus,
          code,
          kind,
          client: normalizeClientLabel(message.client),
        });
      }
      case DRIVE115_GATE_MESSAGE.STATUS: {
        const account = await resolveMessageAccountKey(message.accountKey);
        if (!account.ok) return { success: false, error: account.error };
        return await service.status({ accountKey: account.accountKey });
      }
      case DRIVE115_GATE_MESSAGE.MERGE: {
        const snapshot = sanitizeDrive115GateMergeSnapshot(message.state);
        if (!snapshot) return { success: false, error: '无效的闸门状态快照' };
        const account = await resolveMessageAccountKey(message.accountKey);
        if (!account.ok) return { success: false, error: account.error };
        return await service.merge({
          accountKey: account.accountKey,
          state: snapshot,
          client: normalizeClientLabel(message.client),
        });
      }
      default:
        return { success: false, error: '未知的 115 请求闸门消息类型' };
    }
  } catch (error) {
    console.warn('[115Gate] 处理请求闸门消息失败:', errorText(error));
    return { success: false, error: '处理 115 请求闸门消息失败，请稍后重试' };
  }
}
