/**
 * @file siteDataMessageRouter.ts
 * @description 3.0 新域消息路由（W4b slice 8 最小版）：
 * SITE_DATA:STATUS — 同步状态查询（分区清单 + 每分区记录/opaque 计数、outbox 待发/隔离计数、transport 游标）；
 * SITE_DATA:STATUS_ALL — 不带 endpoint 的全身份汇总（设置页用，只看队列还剩什么）；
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
import { type SiteDataCloudEndpoint } from '../../shared/protocols/siteDataPartition';
import { enqueueSiteDataAction } from '../../platform/storage/siteDataDatabase';
import { peekSiteDataDropsShared } from '../../features/siteData/siteDataDropCounters';
import { peekSiteDataRuntimeContext } from '../../features/siteData/siteDataRuntime';
import { buildSiteDataStatus, collectAllSiteDataStatuses } from '../../features/siteData/siteDataStatusSummary';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 同步状态查询：分区清单 + 每分区镜像计数与游标（含隔离分区，只读、零写入）。 */
async function handleSiteDataStatus(endpoint: SiteDataCloudEndpoint): Promise<Record<string, unknown>> {
  const status = await buildSiteDataStatus(endpoint);
  // 丢弃计数（全上下文视角）：有了它，跃迁之后可以直接读「钩子有没有记到东西」，
  // 不必只等下一个周期出口的聚合 WARN（工单 2026-11-25-ticket-site-data-write-hook-silent-drop 12:1x）。
  return { ...status, drops: await peekSiteDataDropsShared() };
}

/**
 * 全身份汇总：本机存在过的**每个**服务端身份各一行（含换过地址/账号后残留的旧队列）。
 * 面板构造不出 endpoint（要先拿 capabilities 的 datasetEpoch），故这里由存储层自己枚举；
 * 身份只回主机名与账号/设备尾标，完整标识不出门。
 */
async function handleSiteDataStatusAll(): Promise<Record<string, unknown>> {
  const context = peekSiteDataRuntimeContext();
  return {
    endpoints: await collectAllSiteDataStatuses(context?.endpoint ?? null),
    runtimeReady: context !== null,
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
    if (message.type !== 'SITE_DATA:STATUS' && message.type !== 'SITE_DATA:STATUS_ALL' && message.type !== 'SITE_DATA:CONTROL_OP') return false;
    if (message.type === 'SITE_DATA:STATUS_ALL') {
      // 不需要 endpoint：正是要看「本机一共有几路身份」，让面板无从构造的那个缺口由后台补齐。
      handleSiteDataStatusAll()
        .then((data) => sendResponse({ success: true, ...data }))
        .catch((e: unknown) => sendResponse({ success: false, error: e instanceof Error ? e.message : String(e) }));
      return true; // async
    }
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
