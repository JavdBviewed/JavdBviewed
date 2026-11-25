/**
 * @file siteDataMessageRouter.ts
 * @description 3.0 新域消息路由（W4b slice 8 最小版）：
 * SITE_DATA:STATUS — 同步状态查询（分区清单 + 每分区记录/opaque 计数、outbox 待发/隔离计数、transport 游标）；
 * SITE_DATA:CONTROL_OP — 控制操作入队（4a §1.3 八个控制操作走完整校验链，控制池入队，应答 seq+actionId）。
 * endpoint 在消息 payload 中显式给出（settings→endpoint 接线属 Cloud 侧，本 slice 不假设 settings 存在）；
 * 不触碰旧域存储（D12）；不调用任何 transport（无真实网络）。
 */

import { jcsCanonicalize, type JcsValue } from '@javdb/sync-protocol';
import {
  SITE_DATA_CONTROL_OPS,
  buildSiteDataMutation,
  classifySiteDataActionKind,
  type SiteDataPrecondition,
} from '../../features/siteData/siteDataOperations';
import { siteDataPartitionId, type SiteDataCloudEndpoint } from '../../shared/protocols/siteDataPartition';
import {
  enqueueSiteDataAction,
  listSiteDataActions,
  listSiteDataCursorsByPartition,
  listSiteDataOpaque,
  listSiteDataPartitions,
  listSiteDataRecords,
} from '../../platform/storage/siteDataDatabase';
import { peekSiteDataDropsShared } from '../../features/siteData/siteDataDropCounters';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 同步状态查询：分区清单 + 每分区镜像计数与游标（含隔离分区，只读、零写入）。 */
async function handleSiteDataStatus(endpoint: SiteDataCloudEndpoint): Promise<Record<string, unknown>> {
  // endpoint 字段非法在这里以分区码抛出（schema-version / instance-id / non-canonical-cloud-url 等）。
  const currentPartitionId = siteDataPartitionId(endpoint);
  const [partitions, records, opaque] = await Promise.all([
    listSiteDataPartitions(endpoint),
    listSiteDataRecords(endpoint, { includeIsolatedPartitions: true }),
    listSiteDataOpaque(endpoint, { includeIsolatedPartitions: true }),
  ]);
  const summary = await Promise.all(partitions.map(async (partition) => {
    // 每分区显式取（缺省 target=当前分区会把旧分区行滤掉）；includeIsolated 同含 pending 与 isolated。
    const actions = await listSiteDataActions(endpoint, { partitionId: partition.partitionId, includeIsolated: true });
    const cursors = await listSiteDataCursorsByPartition(endpoint, partition.partitionId);
    return {
      partitionId: partition.partitionId,
      status: partition.status,
      datasetEpoch: partition.datasetEpoch,
      records: records.filter((row) => row.partitionId === partition.partitionId).length,
      opaque: opaque.filter((row) => row.partitionId === partition.partitionId).length,
      outboxPending: actions.filter((row) => row.status === 'pending').length,
      outboxIsolated: actions.filter((row) => row.status === 'isolated').length,
      transportCursor: cursors.find((row) => row.name === 'transport')?.value,
    };
  }));
  summary.sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1));
  return {
    endpoint: {
      canonicalCloudUrl: endpoint.canonicalCloudUrl,
      instanceId: endpoint.instanceId,
      accountId: endpoint.accountId,
      schemaVersion: endpoint.schemaVersion,
      datasetEpoch: endpoint.datasetEpoch,
    },
    currentPartitionId,
    partitions: summary,
    // 丢弃计数（全上下文视角）：有了它，跃迁之后可以直接读「钩子有没有记到东西」，
    // 不必只等下一个周期出口的聚合 WARN（工单 2026-11-25-ticket-site-data-write-hook-silent-drop 12:1x）。
    drops: await peekSiteDataDropsShared(),
  };
}

/** 控制操作入队：只收八个控制操作（母本§7.3 控制池），完整校验后控制池入队。 */
async function handleSiteDataControlOp(endpoint: SiteDataCloudEndpoint, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const op = body['op'];
  if (!isPlainObject(op)) {
    throw new Error('site-data-control-op: payload.op must be an operation object');
  }
  const opName = String(op['op']);
  if (!SITE_DATA_CONTROL_OPS.has(opName)) {
    throw new Error(`site-data-control-op: op must be a control operation (got: ${opName})`);
  }
  const preconditions = Array.isArray(body['preconditions']) ? (body['preconditions'] as SiteDataPrecondition[]) : [];
  const envelope = buildSiteDataMutation(endpoint.datasetEpoch, [op], preconditions);
  const kind = classifySiteDataActionKind(envelope.operations);
  const requestJson = jcsCanonicalize(envelope as unknown as JcsValue);
  const seq = await enqueueSiteDataAction(endpoint, {
    actionId: envelope.actionId,
    kind,
    requestJson,
    sizeBytes: new TextEncoder().encode(requestJson).length,
  });
  return { seq, actionId: envelope.actionId, kind };
}

export function registerSiteDataMessageRouter(): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse): boolean | void => {
    if (!message || typeof message !== 'object') return false;
    if (message.type !== 'SITE_DATA:STATUS' && message.type !== 'SITE_DATA:CONTROL_OP') return false;
    const payload = message.payload;
    if (!isPlainObject(payload) || !isPlainObject(payload['endpoint'])) {
      sendResponse({ success: false, error: 'site-data: payload.endpoint required' });
      return false;
    }
    const endpoint = payload['endpoint'] as unknown as SiteDataCloudEndpoint;
    const handler = message.type === 'SITE_DATA:STATUS'
      ? handleSiteDataStatus(endpoint)
      : handleSiteDataControlOp(endpoint, payload);
    handler
      .then((data) => sendResponse({ success: true, ...data }))
      .catch((e: unknown) => sendResponse({ success: false, error: e instanceof Error ? e.message : String(e) }));
    return true; // async
  });
}
