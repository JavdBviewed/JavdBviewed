/**
 * @file gateMessageClient.ts
 * @description 115 账号级请求闸门的 runtime 消息客户端（页面 / 内容脚本 / Dashboard 用）
 * @module features/drive115/gate
 *
 * 后台单例由 backgroundGateService 持有；非后台上下文统一经 DRIVE115_GATE_* 消息访问，
 * 消息体只包含 accountKey/bucket/leaseId/结果标识，不传 token 或原始响应体。
 */

import { sendRuntimeMessage } from '../../../platform/browser/runtimeMessages';
import {
  DRIVE115_GATE_MESSAGE,
  type Drive115GateClient,
  type Drive115GateMergeRequest,
  type Drive115GateMergeResponse,
  type Drive115GateReportInput,
  type Drive115GateReportResponse,
  type Drive115GateReserveInput,
  type Drive115GateReserveResponse,
  type Drive115GateStatusInput,
  type Drive115GateStatusResponse,
} from './gateProtocol';

export function createDrive115GateMessageClient(): Drive115GateClient {
  return {
    reserve(input: Drive115GateReserveInput): Promise<Drive115GateReserveResponse> {
      return sendRuntimeMessage<Drive115GateReserveResponse>({
        ...input,
        type: DRIVE115_GATE_MESSAGE.RESERVE,
      });
    },
    report(input: Drive115GateReportInput): Promise<Drive115GateReportResponse> {
      return sendRuntimeMessage<Drive115GateReportResponse>({
        ...input,
        type: DRIVE115_GATE_MESSAGE.REPORT,
      });
    },
    status(input: Drive115GateStatusInput = {}): Promise<Drive115GateStatusResponse> {
      return sendRuntimeMessage<Drive115GateStatusResponse>({
        ...input,
        type: DRIVE115_GATE_MESSAGE.STATUS,
      });
    },
    merge(input: Drive115GateMergeRequest): Promise<Drive115GateMergeResponse> {
      return sendRuntimeMessage<Drive115GateMergeResponse>({
        ...input,
        type: DRIVE115_GATE_MESSAGE.MERGE,
      });
    },
  };
}

let sharedMessageClient: Drive115GateClient | null = null;

/** 共享的消息客户端（无状态，可复用） */
export function getDrive115GateMessageClient(): Drive115GateClient {
  if (!sharedMessageClient) sharedMessageClient = createDrive115GateMessageClient();
  return sharedMessageClient;
}
