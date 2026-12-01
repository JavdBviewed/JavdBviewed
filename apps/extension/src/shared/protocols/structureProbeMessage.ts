/**
 * @file structureProbeMessage.ts
 * @description 结构探针的消息契约：入口页与后台共用，不含探针实现
 * @module shared/protocols
 */
import type { StructureProbeResult } from '../../features/siteSupport/domain/structureProbe';

/** 消息类型：扩展自身页面 → 后台，请求对当前活动标签页跑一次结构探针。 */
export const STRUCTURE_PROBE_MESSAGE_TYPE = 'SITE:STRUCTURE_PROBE';

export interface StructureProbeRequest {
  type: typeof STRUCTURE_PROBE_MESSAGE_TYPE;
  /** 候选门槛：条目数下限 */
  minItems?: number;
  /** 最多报几个候选 */
  maxCandidates?: number;
  /** 层级形态最多回溯几层 */
  maxDepth?: number;
}

export type StructureProbeFailure =
  | 'not-extension-page'
  | 'no-active-tab'
  | 'not-injectable'
  | 'probe-failed';

export type StructureProbeResponse =
  | { ok: true; result: StructureProbeResult; tabId: number; host: string }
  | { ok: false; reason: StructureProbeFailure };

/** 请求形态校验：只有这一个类型、且站点门槛是可选数字。 */
export function isStructureProbeRequest(message: unknown): message is StructureProbeRequest {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  const record = message as Record<string, unknown>;
  if (record.type !== STRUCTURE_PROBE_MESSAGE_TYPE) return false;
  for (const key of ['minItems', 'maxCandidates', 'maxDepth'] as const) {
    const value = record[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) return false;
  }
  return true;
}
