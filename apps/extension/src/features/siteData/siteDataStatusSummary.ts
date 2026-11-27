/**
 * @file siteDataStatusSummary.ts
 * @description 站点数据本地队列的只读汇总：把「某个服务端身份下还剩多少没发出去」算清楚。
 *
 * 为什么单独成模块：`SITE_DATA:STATUS` 的计数逻辑原先长在消息路由里，而设置页要展示的是
 * **本机存在过的所有服务端身份**（换过地址/账号后残留的旧队列），需要一个不带 endpoint
 * 也能查的入口；把算法收在这里，路由与面板共用同一份实现，避免两处口径漂移。
 *
 * 隐私口径：汇总结果只给主机名与账号/设备尾标（`…尾 6 位`），不回显完整标识；
 * 这里只读 IndexedDB，不发起任何网络请求，也不写库。
 */
import { siteDataEndpointKey, siteDataPartitionId, type SiteDataCloudEndpoint } from '../../shared/protocols/siteDataPartition';
import {
  listSiteDataActions,
  listSiteDataCursorsByPartition,
  listSiteDataEndpoints,
  listSiteDataOpaque,
  listSiteDataPartitions,
  listSiteDataRecords,
} from '../../platform/storage/siteDataDatabase';

/** 单个服务端身份下的分区明细。 */
export interface SiteDataPartitionSummary {
  partitionId: string;
  status: string;
  datasetEpoch: string;
  records: number;
  opaque: number;
  outboxPending: number;
  outboxIsolated: number;
  transportCursor?: string;
}

/** `SITE_DATA:STATUS` 的应答体（路由与内部汇总共用）。 */
export interface SiteDataStatusPayload {
  endpoint: {
    canonicalCloudUrl: string;
    instanceId: string;
    accountId: string;
    schemaVersion: number;
    datasetEpoch: string;
  };
  currentPartitionId: string;
  partitions: SiteDataPartitionSummary[];
}

/**
 * 面板视图的分区行：**不给原始 `partitionId`**。
 * 分区键是 JCS 序列化出来的元组，里面**嵌着完整账号 id**（`["id",1,<url>,<instance>,<account>,1,<epoch>]`），
 * 原样回给界面就等于把「只出尾标」这条口径从后门漏掉；这里只给 8 位尾标用于区分。
 */
export interface SiteDataEndpointPartitionRow {
  partitionRef: string;
  status: string;
  datasetEpoch: string;
  records: number;
  opaque: number;
  outboxPending: number;
  outboxIsolated: number;
  hasTransportCursor: boolean;
}

/** 汇总给面板的一行：一个本机存在过的服务端身份。 */
export interface SiteDataEndpointSummary {
  host: string;
  instanceId: string;
  accountIdTail: string;
  deviceIdTail: string;
  datasetEpoch: string;
  /** 是否当前正在使用的身份；运行时没有上下文时为 null（未知，不当真也不当假）。 */
  isCurrent: boolean | null;
  /** 该身份在运行时上下文里的分区是否已不是最新数据集（换库/重置过）。 */
  epochMatchesRuntime: boolean | null;
  totals: {
    partitions: number;
    records: number;
    opaque: number;
    outboxPending: number;
    outboxIsolated: number;
  };
  partitions: SiteDataEndpointPartitionRow[];
}

function tail6(value: string): string {
  const text = String(value ?? '');
  return text.length <= 6 ? text : text.slice(-6);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** 从 endpoints 表的一行还原查询所需的身份（表里存的就是构造分区键的全套字段）。 */
function endpointFromRow(row: {
  canonicalCloudUrl: string;
  instanceId: string;
  accountId: string;
  deviceId: string;
  schemaVersion: 1;
  currentDatasetEpoch: string;
}): SiteDataCloudEndpoint {
  return {
    canonicalCloudUrl: row.canonicalCloudUrl,
    instanceId: row.instanceId,
    accountId: row.accountId,
    schemaVersion: 1,
    datasetEpoch: row.currentDatasetEpoch,
    deviceId: row.deviceId,
  };
}

/** 算一个身份的分区明细；分区数很少（每身份每 epoch 一行），不做额外缓存。 */
export async function buildSiteDataStatus(endpoint: SiteDataCloudEndpoint): Promise<SiteDataStatusPayload> {
  // endpoint 字段非法会在这里以分区码抛出（schema-version / instance-id / non-canonical-cloud-url 等）。
  const currentPartitionId = siteDataPartitionId(endpoint);
  const [partitions, records, opaque] = await Promise.all([
    listSiteDataPartitions(endpoint),
    listSiteDataRecords(endpoint, { includeIsolatedPartitions: true }),
    listSiteDataOpaque(endpoint, { includeIsolatedPartitions: true }),
  ]);
  const summary = await Promise.all(partitions.map(async (partition) => {
    // 每分区显式取：缺省 target 是当前分区，会把旧分区的行滤掉；includeIsolated 同含 pending 与 isolated。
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
    } satisfies SiteDataPartitionSummary;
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
  };
}

/**
 * 汇总本机所有服务端身份。`current` 来自运行时上下文（可能为 null：还没同步成功过），
 * 只用来标注「是不是现在这一路」，不参与计数。
 */
export async function collectAllSiteDataStatuses(
  current: SiteDataCloudEndpoint | null,
): Promise<SiteDataEndpointSummary[]> {
  const rows = await listSiteDataEndpoints();
  const currentKey = current ? siteDataEndpointKey(current) : null;
  const out = await Promise.all(rows.map(async (row) => {
    const endpoint = endpointFromRow(row);
    const status = await buildSiteDataStatus(endpoint);
    const totals = status.partitions.reduce(
      (acc, item) => ({
        partitions: acc.partitions + 1,
        records: acc.records + item.records,
        opaque: acc.opaque + item.opaque,
        outboxPending: acc.outboxPending + item.outboxPending,
        outboxIsolated: acc.outboxIsolated + item.outboxIsolated,
      }),
      { partitions: 0, records: 0, opaque: 0, outboxPending: 0, outboxIsolated: 0 },
    );
    return {
      host: hostOf(row.canonicalCloudUrl),
      instanceId: row.instanceId,
      accountIdTail: tail6(row.accountId),
      deviceIdTail: tail6(row.deviceId),
      datasetEpoch: row.currentDatasetEpoch,
      isCurrent: currentKey === null ? null : siteDataEndpointKey(endpoint) === currentKey,
      epochMatchesRuntime: current ? current.datasetEpoch === row.currentDatasetEpoch : null,
      totals,
      partitions: status.partitions.map((item) => ({
        partitionRef: item.partitionId.slice(-8),
        status: item.status,
        datasetEpoch: item.datasetEpoch,
        records: item.records,
        opaque: item.opaque,
        outboxPending: item.outboxPending,
        outboxIsolated: item.outboxIsolated,
        hasTransportCursor: typeof item.transportCursor === 'string' && item.transportCursor.length > 0,
      })),
    } satisfies SiteDataEndpointSummary;
  }));
  // 当前身份排最前，其余按主机名稳定排序，便于人眼比对。
  out.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent === true ? -1 : 1;
    return a.host === b.host ? a.instanceId.localeCompare(b.instanceId) : a.host.localeCompare(b.host);
  });
  return out;
}

/** 页面拿到的汇总结果。`source` 说明数字是从后台拿的还是本页直接算的。 */
export interface SiteDataQueueSummary {
  source: 'background' | 'local';
  runtimeReady: boolean;
  endpoints: SiteDataEndpointSummary[];
}

/**
 * 设置页入口：优先问后台（那边有运行时上下文，能标出「哪一路是当前在用的」）；
 * 后台不应答就退回本页直接算——旧版本的服务端工作脚本没有这条路由，
 * 此时 `isCurrent` 一律是 null（未知），但「每路还剩多少没发出去」照样能看。
 */
export async function loadSiteDataQueueSummary(): Promise<SiteDataQueueSummary> {
  try {
    const res = await new Promise<Record<string, unknown>>((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'SITE_DATA:STATUS_ALL' }, (reply: unknown) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) reject(new Error(lastError.message || 'site-data-status-all-failed'));
        else resolve((reply ?? {}) as Record<string, unknown>);
      });
    });
    if (res.success === true && Array.isArray(res.endpoints)) {
      return {
        source: 'background',
        runtimeReady: res.runtimeReady === true,
        endpoints: res.endpoints as SiteDataEndpointSummary[],
      };
    }
  } catch {
    // 后台没这条路由（或没起来）：静默退回本地算，不让设置页报错。
  }
  return { source: 'local', runtimeReady: false, endpoints: await collectAllSiteDataStatuses(null) };
}
