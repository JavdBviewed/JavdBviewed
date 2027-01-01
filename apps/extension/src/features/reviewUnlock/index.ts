/**
 * @file index.ts
 * @description 评论解锁统一导出：V2 设备签名（注册设备 → HMAC-SHA256 请求头）+ JavBus 番号
 *   到 JavDB UUID 的搜索解析。API 侧 2027-01 升级后旧 `jdSignature`（md5）签名整体返回
 *   UpgradeRequired，故签名改为与 JAV-JHS 新版一致的设备方案：
 *   1. 注册：POST /api/v2/devices，body {platform,app_version,app_version_number}，
 *      canonical = JD2\nPOST\n/api/v2/devices\n\n{sha256(body)}\n{ts}\n{nonce}\n{initKey}，
 *      sign = HMAC-SHA256(initSecret, canonical)，头 x-jd-device/x-jd-key/x-jd-ts/x-jd-nonce/x-jd-sign；
 *   2. 请求：canonical = JD2\n{METHOD}\n{path}\n{query}\n{sha256(body)}\n{ts}\n{nonce}\n{device_id}，
 *      sign = HMAC-SHA256(device_secret, canonical)，头 x-jd-device/x-jd-ts/x-jd-nonce/x-jd-sign；
 *   3. 服务端返回 action=InvalidSignature/DeviceExpired 时清除凭证重注册并重试一次。
 *   JavBus 番号不在 API 的 UUID 空间内（直接查返回 ResourceNotFound），故评论取数前先经
 *   JavDB 搜索页（需登录态）把番号解析为 /v/{uuid}，再按 UUID 取评论。
 * @module features/reviewUnlock
 */
import { log } from '../contentState';
import { bgFetchJSON, bgFetchText } from '../../platform/network/clientFetch';
import { sha256Hex, hmacSha256Hex, makeNonce } from '../../shared/utils/sha256';
import { normalizeVideoCode } from '../embyLibrary/domain/libraryIndex';

export interface ReviewData {
  id: string;
  content: string;
  author: string;
  rating?: number;
  date: string;
  likes?: number;
}

export interface ReviewResponse {
  success: boolean;
  data?: ReviewData[];
  error?: string;
  total?: number;
}

/** 设备凭证（注册后保存于 localStorage，跨页面复用）。 */
export interface JdDeviceCredentials {
  device_id: string;
  device_secret: string;
}

/** 注册用初始键与初始密钥（与 JAV-JHS 新版一致）。 */
const INIT_DEVICE_ID = 'zgderkluz0';
const INIT_DEVICE_SECRET = 'e1184d85e8e82e466ecc6d6932462eeae0ef6856f15288222234d107b1f812b6';
/** 设备凭证存储键。 */
const DEVICE_STORAGE_KEY = 'jhs_jd_device';
/** 番号解析缓存窗口（ms）：命中 UUID 缓存 300 秒，未命中缓存 60 秒（登录态补齐后尽快可解析）。 */
const RESOLVE_UUID_TTL_MS = 300_000;
const RESOLVE_MISS_TTL_MS = 60_000;

/** JavDB UUID 形态：6 位字母数字且大小写混合（JavBus 番号带连字符或纯数字，走解析）。 */
export function isJavdbUuid(id: string): boolean {
  return /^[A-Za-z0-9]{6}$/.test(id) && /[a-z]/.test(id) && /[A-Z]/.test(id);
}

const resolveCache = new Map<string, { at: number; uuid: string | null }>();

/** 清空番号解析缓存（测试与功能开关切换时使用）。 */
export function clearJavdbMovieIdCache(): void {
  resolveCache.clear();
}

/**
 * 去掉 JavBus 番号尾部的日期后缀（FJIN-179_2026-12-31 → FJIN-179）。
 * 番号主正则的负向环视会被 `_2026-12-31` 挡住，normalizeVideoCode 对其返回 null，
 * 故搜索与比对前必须先剥后缀。
 */
export function stripCodeDateSuffix(code: string): string {
  return code.replace(/[-_]\d{4}-\d{2}-\d{2}$/, '');
}

/**
 * JavBus 番号 → JavDB UUID：抓取 JavDB 搜索页（登录态 Cookie 随 background 代理带上），
 * 按结果链接文本里的番号精确匹配 /v/{uuid}；无精确命中且仅一个候选时回退该候选。
 */
export async function resolveJavdbMovieId(code: string): Promise<string | null> {
  const stripped = stripCodeDateSuffix(code);
  const key = stripped.toUpperCase();
  const hit = resolveCache.get(key);
  if (hit) {
    const ttl = hit.uuid ? RESOLVE_UUID_TTL_MS : RESOLVE_MISS_TTL_MS;
    if (Date.now() - hit.at <= ttl) return hit.uuid;
  }
  let uuid: string | null = null;
  try {
    const resp = await bgFetchText({
      url: `https://javdb.com/search?q=${encodeURIComponent(stripped)}&f=all`,
      timeoutMs: 15000,
      withCookies: true,
    });
    if (resp.success && resp.text) {
      const candidates: string[] = [];
      const linkRe = /<a[^>]*href="\/v\/([A-Za-z0-9]{6})"[^>]*>([\s\S]*?)<\/a>/g;
      let match: RegExpExecArray | null;
      while ((match = linkRe.exec(resp.text))) {
        const text = match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const codeMatch = text.match(/[A-Za-z]{2,6}-\d{2,5}/);
        if (codeMatch && codeMatch[0].toUpperCase() === key) {
          uuid = match[1];
          break;
        }
        candidates.push(match[1]);
      }
      if (!uuid) {
        const unique = Array.from(new Set(candidates));
        if (unique.length === 1) uuid = unique[0];
      }
    }
  } catch (error) {
    log('[ReviewBreaker] resolve search failed', error);
    uuid = null;
  }
  resolveCache.set(key, { at: Date.now(), uuid });
  return uuid;
}

/**
 * 评论区服务：设备签名 + 番号解析 + 取数映射。
 */
export class ReviewBreakerService {
  private static readonly API_BASE = 'https://jdforrepam.com/api';

  /** 注册设备并保存凭证；服务端拒绝时抛错（带 action/message）。 */
  static async registerDevice(): Promise<JdDeviceCredentials> {
    const body = JSON.stringify({
      platform: 'android',
      app_version: 'official',
      app_version_number: '1.9.44',
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = makeNonce();
    const canonical = ['JD2', 'POST', '/api/v2/devices', '', sha256Hex(body), ts, nonce, INIT_DEVICE_ID].join('\n');
    const sign = hmacSha256Hex(INIT_DEVICE_SECRET, canonical);
    const resp = await bgFetchJSON<any>({
      url: `${this.API_BASE}/v2/devices`,
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'x-jd-device': INIT_DEVICE_ID,
        'x-jd-key': INIT_DEVICE_ID,
        'x-jd-ts': ts,
        'x-jd-nonce': nonce,
        'x-jd-sign': sign,
      },
      timeoutMs: 15000,
    });
    const payload = resp.data;
    const deviceId = payload?.data?.device_id;
    const deviceSecret = payload?.data?.device_secret;
    if (!resp.success || !payload?.success || !deviceId || !deviceSecret) {
      const detail = [payload?.action, payload?.message].filter(Boolean).join(' ');
      throw new Error(detail || resp.error || `注册设备失败 HTTP ${resp.status}`);
    }
    const credentials: JdDeviceCredentials = { device_id: deviceId, device_secret: deviceSecret };
    try {
      localStorage.setItem(DEVICE_STORAGE_KEY, JSON.stringify(credentials));
    } catch {}
    log(`[ReviewBreaker] Registered device: ${deviceId}`);
    return credentials;
  }

  /** 读取已存设备凭证；缺失或损坏时注册新设备。 */
  static async getDeviceCredentials(): Promise<JdDeviceCredentials> {
    try {
      const stored = localStorage.getItem(DEVICE_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && typeof parsed.device_id === 'string' && parsed.device_id
          && typeof parsed.device_secret === 'string' && parsed.device_secret) {
          return parsed as JdDeviceCredentials;
        }
      }
    } catch {}
    return this.registerDevice();
  }

  /** 清除设备凭证（签名失效/设备过期时调用，触发重注册）。 */
  static clearDeviceCredentials(): void {
    try {
      localStorage.removeItem(DEVICE_STORAGE_KEY);
    } catch {}
  }

  /**
   * 为一次 GET 请求生成 V2 设备签名头。url 需含完整 query（canonical 的 query 段与请求一致）。
   */
  static async signedHeaders(method: string, url: string): Promise<Record<string, string>> {
    const parsed = new URL(url);
    const apiIndex = parsed.pathname.indexOf('/api/');
    const apiPath = apiIndex >= 0 ? parsed.pathname.slice(apiIndex) : parsed.pathname;
    const query = parsed.search.startsWith('?') ? parsed.search.slice(1) : '';
    const credentials = await this.getDeviceCredentials();
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = makeNonce();
    const canonical = ['JD2', method.toUpperCase(), apiPath, query, sha256Hex(''), ts, nonce, credentials.device_id].join('\n');
    const sign = hmacSha256Hex(credentials.device_secret, canonical);
    return {
      'Accept': 'application/json',
      'x-jd-device': credentials.device_id,
      'x-jd-ts': ts,
      'x-jd-nonce': nonce,
      'x-jd-sign': sign,
    };
  }

  /**
   * 发送签名请求；服务端返回 InvalidSignature/DeviceExpired 时重注册并重试一次。
   */
  private static async makeRequest(url: string, params: Record<string, string> = {}, retryAuth = true): Promise<any> {
    const queryString = new URLSearchParams(params).toString();
    const fullUrl = queryString ? `${url}?${queryString}` : url;
    const headers = await this.signedHeaders('GET', fullUrl);
    const resp = await bgFetchJSON<any>({
      url: fullUrl,
      method: 'GET',
      headers,
      timeoutMs: 15000,
    });
    const payload = resp.data;
    if (!resp.success || !payload?.success) {
      const action = payload?.action;
      if (retryAuth && (action === 'InvalidSignature' || action === 'DeviceExpired' || action === 'InvalidAppKey')) {
        log(`[ReviewBreaker] ${action}, re-registering device`);
        this.clearDeviceCredentials();
        return this.makeRequest(url, params, false);
      }
      const serverMsg = payload?.message || payload?.error;
      throw new Error(serverMsg ? `HTTP ${resp.status}: ${serverMsg}` : (resp.error || `HTTP ${resp.status}`));
    }
    return payload;
  }

  /**
   * 主路径：取 JavDB 网页评论页解析（Cookie 鉴权、无需签名；服务端拒绝 Chrome 的 TLS
   * 指纹，签名 API 只对 node/curl 类客户端开放，故网页优先）。抓取失败返回 null 交由
   * 签名 API 回退；页面是登录墙时给出明确文案；无评论返回空表。
   */
  private static async fetchReviewsFromWeb(id: string, page: number, limit: number): Promise<ReviewResponse | null> {
    let resp: { success: boolean; status: number; text?: string; error?: string };
    try {
      resp = await bgFetchText({
        url: `https://javdb.com/v/${id}/reviews/lastest?page=${page}`,
        timeoutMs: 15000,
        withCookies: true,
      });
    } catch {
      return null;
    }
    if (!resp.success || !resp.text) return null;
    const doc = new DOMParser().parseFromString(resp.text, 'text/html');
    const nodes = Array.from(doc.querySelectorAll('dl.review-items > dt.review-item'));
    if (nodes.length === 0) {
      const bodyText = doc.body?.textContent || '';
      if (doc.querySelector('.navbar-item[href="/login"]') || bodyText.includes('Sign in')) {
        return { success: false, error: 'JavDB 需要登录态才能查看评论' };
      }
      return { success: true, data: [], total: 0 };
    }
    const reviews: ReviewData[] = nodes.slice(0, limit).map((node, index) => {
      const title = node.querySelector('.review-title');
      const titleClone = title ? title.cloneNode(true) as Element : null;
      titleClone?.querySelectorAll('.report, .likes, .score-stars, .time').forEach(el => el.remove());
      const stars = title ? title.querySelectorAll('.score-stars > i.icon-star:not(.gray)').length : 0;
      const likes = parseInt(title?.querySelector('.likes .likes-count')?.textContent || '', 10) || 0;
      const idMatch = (node.getAttribute('id') || '').match(/review-item-(\d+)/);
      return {
        id: idMatch ? idMatch[1] : String(index),
        content: (node.querySelector('.content')?.textContent || '').trim(),
        author: (titleClone?.textContent || '').replace(/\u00a0/g, ' ').trim() || '匿名用户',
        rating: stars || undefined,
        date: (title?.querySelector('.time')?.textContent || '').trim() || new Date().toISOString(),
        likes,
      };
    });
    return { success: true, data: reviews, total: reviews.length };
  }

  /**
   * 获取影片评论。movieId 为 JavDB UUID 时直接取数；JavBus 番号先经搜索解析为 UUID。
   * 取数主路径走 JavDB 网页评论页（/v/{uuid}/reviews/lastest，Cookie 鉴权，Chrome 的 TLS
   * 指纹可通过）；jdforrepam 签名 API 作为回退（实测服务端拒绝 Chrome 的 TLS 指纹，
   * 仅 node/curl 类客户端可通过）。
   */
  static async getReviews(movieId: string, page: number = 1, limit: number = 20): Promise<ReviewResponse> {
    try {
      let id = movieId;
      if (!isJavdbUuid(id)) {
        const normalized = normalizeVideoCode(movieId) ?? stripCodeDateSuffix(movieId);
        const resolved = await resolveJavdbMovieId(normalized);
        if (!resolved) {
          return {
            success: false,
            error: 'JavDB 搜索未找到该番号（可能需要 JavDB 登录态）',
          };
        }
        id = resolved;
      }
      log(`[ReviewBreaker] Fetching reviews for movie: ${id}, page: ${page}`);

      const web = await this.fetchReviewsFromWeb(id, page, limit);
      if (web) return web;

      const url = `${this.API_BASE}/v1/movies/${id}/reviews`;

      const sorts = ['hotly', 'hot', 'latest'];
      let response: any | null = null;
      let lastErr: any = null;
      for (const s of sorts) {
        try {
          response = await this.makeRequest(url, { page: String(page), sort_by: s, limit: String(limit) });
          break;
        } catch (e) {
          lastErr = e;
          log(`[ReviewBreaker] sort_by=${s} failed`, e);
        }
      }
      if (!response) {
        throw lastErr || new Error('请求失败');
      }

      if (!response.data || !response.data.reviews) {
        return {
          success: false,
          error: '获取评论数据失败',
        };
      }

      const reviews: ReviewData[] = response.data.reviews.map((review: any) => ({
        id: review.id || Math.random().toString(36),
        content: review.content || review.comment || '',
        author: review.author || review.username || '匿名用户',
        rating: review.rating || review.score,
        date: review.created_at || review.date || new Date().toISOString(),
        likes: review.likes || review.up_votes || review.likes_count || 0,
      }));

      log(`[ReviewBreaker] Successfully fetched ${reviews.length} reviews`);

      return {
        success: true,
        data: reviews,
        total: response.data.total || reviews.length,
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : '未知错误';
      log(`[ReviewBreaker] Error fetching reviews:`, error);

      return {
        success: false,
        error: `获取评论失败: ${errorMsg}`,
      };
    }
  }

  /**
   * 检查评论是否应该被过滤
   */
  static shouldFilterReview(review: ReviewData, filterKeywords: string[]): boolean {
    if (!filterKeywords.length) return false;

    const content = review.content.toLowerCase();
    return filterKeywords.some(keyword =>
      content.includes(keyword.toLowerCase())
    );
  }

  /**
   * 获取过滤关键词列表
   */
  static getFilterKeywords(): string[] {
    try {
      const keywords = localStorage.getItem('review_filter_keywords');
      return keywords ? JSON.parse(keywords) : [];
    } catch {
      return [];
    }
  }

  /**
   * 保存过滤关键词
   */
  static saveFilterKeywords(keywords: string[]): void {
    localStorage.setItem('review_filter_keywords', JSON.stringify(keywords));
  }

  /**
   * 添加过滤关键词
   */
  static addFilterKeyword(keyword: string): void {
    const keywords = this.getFilterKeywords();
    if (!keywords.includes(keyword)) {
      keywords.push(keyword);
      this.saveFilterKeywords(keywords);
    }
  }
}

export const reviewBreakerService = ReviewBreakerService;