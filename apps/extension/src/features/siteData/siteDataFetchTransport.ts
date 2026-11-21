/**
 * @file siteDataFetchTransport.ts
 * @description P7b 生产接线：site-data fetch 传输层（4a §4.2 六路由，与 Go 端 site_data_*.go 逐字对齐）。
 *  - 实现 SiteDataTransport（transactions 发送）与 SiteDataPullTransport（bootstrap/changes/capabilities），
 *    并附 stream 注册 POST /v1/site-data/streams（母本§4.1：注册成功前不得发 observe；
 *    引擎壳无此调用——本切片在生产侧补齐，已按协议缺口上报）。
 *  - 鉴权 = Bearer 云会话（只读复用 cloud_sync_session_v1；无 token 时裸发请求，服务端 401/403
 *    由上层按 §4.3 auth / pull-error 分类）；
 *  - 网络层异常（fetch 抛错/abort/超时）一律返回 status=0 + outcomeUnknown=true，绝不抛出
 *    （母本§7.2：结果不明→原 actionId 原正文重试；puller 侧 transport-unknown 不动游标）。
 *  - 测试不触真实网络：注入 fetchImpl。
 * @module features/siteData
 */
import { jcsCanonicalize, type JcsValue } from '@javdb/sync-protocol';
import type { SiteDataTransport, SiteDataTransportResponse } from './siteDataMutation';
import type { SiteDataPullTransport } from './siteDataBootstrap';

const EMPTY_BODY = new Uint8Array(0);

export interface SiteDataFetchTransportOptions {
  /** cloud 规范基址（normalizeCloudUrl 产物形态：无尾斜杠）；返回空串=未配置，请求按结果不明处理。 */
  getCanonicalBaseUrl: () => Promise<string>;
  /** Bearer 访问令牌；null=无会话（仍发请求，期待 401 → auth 分类）。 */
  getAccessToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  /** 单请求超时毫秒（缺省 15000）。 */
  timeoutMs?: number;
}

/**
 * 生产 fetch 传输：五个方法 URL/方法/头与 Go handler 逐字对应——
 *  - POST {base}/v1/site-data/transactions（body=requestJson 原文，site_data_planner.go 先核 raw≤1MiB）；
 *  - POST {base}/v1/site-data/bootstrap（空 body；site_data_bootstrap.go 非空→400 body-must-be-empty）；
 *  - GET  {base}/v1/site-data/bootstrap/{id}?pageToken=…；
 *  - GET  {base}/v1/site-data/changes?cursor=…（cursor 缺省=起始位）；
 *  - GET  {base}/v1/site-data/capabilities；
 *  - POST {base}/v1/site-data/streams（三字段闭集 {schemaVersion,datasetEpoch,streamId}，JCS 规范形态）。
 */
export class SiteDataFetchTransport implements SiteDataTransport, SiteDataPullTransport {
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: SiteDataFetchTransportOptions) {
    // fetch 必须保持原生 receiver 调用：解绑存引用再以实例为 this 调用会
    // TypeError: Illegal invocation（旧域 requestScheduler.ts:55-57 同坑先例）。
    this.fetchFn = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
    this.timeoutMs = opts.timeoutMs ?? 15000;
  }

  /** 出站事务：URL 由 sender 依 endpoint 构造（buildTransactionsUrl），此处原样 POST。 */
  async postTransactions(url: string, requestJson: string): Promise<SiteDataTransportResponse> {
    return this.request('POST', url, requestJson, true);
  }

  async postBootstrap(): Promise<SiteDataTransportResponse> {
    const base = await this.opts.getCanonicalBaseUrl();
    // 服务端强制空 body（site_data_bootstrap.go：非空 → 400 body-must-be-empty）。
    return this.request('POST', `${base}/v1/site-data/bootstrap`, '', false);
  }

  async getBootstrapPage(bootstrapId: string, pageToken: string): Promise<SiteDataTransportResponse> {
    const base = await this.opts.getCanonicalBaseUrl();
    return this.request('GET', `${base}/v1/site-data/bootstrap/${encodeURIComponent(bootstrapId)}?pageToken=${encodeURIComponent(pageToken)}`, undefined, false);
  }

  async getChanges(cursor?: string): Promise<SiteDataTransportResponse> {
    const base = await this.opts.getCanonicalBaseUrl();
    const query = cursor === undefined || cursor === '' ? '' : `?cursor=${encodeURIComponent(cursor)}`;
    return this.request('GET', `${base}/v1/site-data/changes${query}`, undefined, false);
  }

  async getCapabilities(): Promise<SiteDataTransportResponse> {
    const base = await this.opts.getCanonicalBaseUrl();
    return this.request('GET', `${base}/v1/site-data/capabilities`, undefined, false);
  }

  /** 生产流注册（observe 前置，幂等：同设备重复=200 existing；异设备占用=409 revision-conflict）。 */
  async registerStream(input: { datasetEpoch: string; streamId: string }): Promise<SiteDataTransportResponse> {
    const base = await this.opts.getCanonicalBaseUrl();
    const body = jcsCanonicalize({ schemaVersion: 1, datasetEpoch: input.datasetEpoch, streamId: input.streamId } as unknown as JcsValue);
    return this.request('POST', `${base}/v1/site-data/streams`, body, true);
  }

  private async request(method: 'GET' | 'POST', url: string, body: string | undefined, jsonContentType: boolean): Promise<SiteDataTransportResponse> {
    if (!url.startsWith('http')) return { status: 0, bodyBytes: EMPTY_BODY, outcomeUnknown: true };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const token = await this.opts.getAccessToken();
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (jsonContentType && body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await this.fetchFn(url, { method, headers, body, signal: controller.signal });
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { status: res.status, bodyBytes: bytes };
    } catch (err) {
      console.warn('[site-data] transport request failed:', url, err instanceof Error ? err.name + ': ' + err.message : String(err));
      return { status: 0, bodyBytes: EMPTY_BODY, outcomeUnknown: true };
    } finally {
      clearTimeout(timer);
    }
  }
}

export function createSiteDataFetchTransport(opts: SiteDataFetchTransportOptions): SiteDataFetchTransport {
  return new SiteDataFetchTransport(opts);
}
