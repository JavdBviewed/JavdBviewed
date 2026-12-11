/**
 * @file scoutRules.ts
 * @description 全站侦察（scout）域名判定规则——纯函数，可单测。
 *   移植自 javbuddy scout.js 第 716 轮（判据经三次收紧，防误伤普通英文站）。
 *   规则 A：javdb 镜像（javdb+任意位数数字+.com）。
 *   规则 B：bus/dmm 系（站点防屏蔽地址，词素切分判定）。
 * @module utils
 */

/**
 * 取主机名末两段为主域（a.b.com → b.com；javbus.com → javbus.com；www.javdb580.com → javdb580.com）。
 * 第 716 轮修法：贪婪正则会吃掉子域只剩 TLD、只剥一层会把裸域剥错——取末两段最稳。
 */
export function siteBaseOf(host: string): string {
  const parts = String(host || '').toLowerCase().split('.').filter(Boolean);
  if (parts.length >= 2) return parts.slice(-2).join('.');
  return parts[0] || '';
}

/**
 * 规则 A：javdb 规律镜像域名。主体形如 javdb+任意位数数字，顶级域 .com。
 * 命中：javdb.com / javdb570.com / javdb580.com / javdb6570.com / www.javdb580.com / a.b.javdb580.com。
 */
export function isJavdbMirror(host: string): boolean {
  return /^(?:[a-z0-9-]+\.)*javdb\d*\.com$/.test(String(host || '').toLowerCase());
}

/** 紧凑词素表：站点域名里实际出现的短词（长度 ≤4）。business/ticket 等普通词不在表内 → 自动排除。 */
const BUS_OK = new Set([
  'bus', 'dmm', 'jav', 'see', 'seed', 'fan', 'cdn', 'new', 'old', 'nn', 'hd', 'dm',
  'av', 'vip', 'pro', 'app', 'ok', 'cc', 'to', 'me', 'tv', 'io', 'co', 'my', 'go', 'up',
  'best', 'top',
]);

/** 已知 BUS 主体（多词素拼接）：站点防屏蔽域名从这些根词派生（加序号、加前缀词素）。 */
const BUS_KNOWN_SUB = new Set([
  'javbus', 'dmmbus', 'busdmm', 'dmmsee', 'seedmm', 'busfan', 'buscdn', 'busjav',
  'cdnbus', 'javdmm', 'dmmjav', 'bussee', 'dmmcdn', 'busdmm2',
]);

/**
 * 规则 B：bus/dmm 系域名（javbus 站防屏蔽地址）。
 * 判据（第 716 轮 v3）：主体 ≤12 字符、不含连字符、非裸 bus/dmm；主体切分成词素段后，
 * 每段须为纯数字 / 已知主体 / 词素表内短词，且至少一段含 bus|dmm 核心；
 * 或为紧凑组合（bus|dmm+1~4 字母，或 1~4 字母+bus|dmm）。
 * 命中：javbus.com / javbus2.com / seedmm.casa / dmmsee.casa / busdmm.casa 这类 .com/.casa 系。
 * 排除：business.com / businesstoday.com / dmm-lab.com / bus.com / dmm.com。
 */
export function isBusFamily(host: string): boolean {
  const h = String(host || '').toLowerCase();
  const m = h.match(/^(?:[a-z0-9-]+\.)*([a-z0-9-]+)\.(?:com|casa)$/);
  if (!m) return false;
  return isBusFamilyBody(m[1]);
}

/**
 * 同一套词素判据，但不限定顶级域：横幅里出现的新后缀（javbus.hair 这类）
 * 走这里收，普通英文站（business.com，主体切不出词素）照样排除。
 */
export function isBusFamilyAnyTld(host: string): boolean {
  const body = siteBaseOf(host).split('.')[0] ?? '';
  if (!body) return false;
  return isBusFamilyBody(body);
}

/** 规则 B 的词素判据本体（入参是域名主体，不含后缀） */
function isBusFamilyBody(b: string): boolean {
  if (b.length > 12 || b.includes('-') || /^(?:bus|dmm)$/.test(b)) return false;

  // 词素切分：优先贪心切出已知主体前缀，再按数字↔字母边界切。
  const segs: string[] = [];
  let rest = b;
  let guard = 0;
  while (rest && guard++ < 12) {
    let hit: string | null = null;
    for (const k of BUS_KNOWN_SUB) {
      if (k.length > 4 && rest.startsWith(k) && (!hit || k.length > hit.length)) hit = k;
    }
    if (hit) { segs.push(hit); rest = rest.slice(hit.length); continue; }
    const mm = rest.match(/^([a-z]+)|^(\d{1,4})/);
    if (!mm) break;
    segs.push(mm[0]);
    rest = rest.slice(mm[0].length);
  }

  let allSeg = true;
  let hasCore = false;
  for (const sg of segs) {
    if (/^\d{1,4}$/.test(sg)) continue; // 纯数字段合法（bus2 / javbus3）
    if (BUS_KNOWN_SUB.has(sg)) { if (/(?:bus|dmm)/.test(sg)) hasCore = true; continue; }
    if (sg.length <= 4 && BUS_OK.has(sg)) { if (sg === 'bus' || sg === 'dmm') hasCore = true; continue; }
    allSeg = false;
  }
  if (allSeg && hasCore) return true;

  // 紧凑组合兜底：无法切分时，bus/dmm+1~4 字母 或 1~4 字母+bus/dmm。
  return /^(?:bus|dmm)[a-z]{1,4}$/.test(b) || /^[a-z]{1,4}(?:bus|dmm)$/.test(b);
}

/**
 * 横幅同族过滤：域名主体含 bus|dmm 即收（横幅是站点自己发布的权威名单，
 * 比域名规律更宽，新顶级域如 javbus.hair 也能收进）。排除主域自身。
 */
export function isBannerSameFamily(dom: string, base: string): boolean {
  if (!dom || dom === base) return false;
  return /(?:bus|dmm)/.test(dom);
}

/** manifest 的最小形状（运行时取 chrome.runtime.getManifest()，测试可直接喂夹具） */
export interface ScoutManifestLike {
  content_scripts?: Array<{ js?: string[]; matches?: string[] }> | null;
}

/**
 * 从 manifest 的 content_scripts 里取「静态已覆盖」的主机（可注册域）。
 *
 * 静态清单里的站点走 manifest 注入，scout 不再重复请求注入、也不再动态注册。
 * 只认具体主机：`*://*.javbus.com/*` → javbus.com、`*://javdb570.com/*` → javdb570.com；
 * `<all_urls>`、`http:` 与 `https:` 全站通配（含本脚本自己那条全站条目）一律不算覆盖。
 */
export function staticScoutHosts(manifest?: ScoutManifestLike | null): string[] {
  const hosts = new Set<string>();
  for (const entry of manifest?.content_scripts ?? []) {
    for (const pattern of entry?.matches ?? []) {
      const match = /^(?:https?|\*):\/\/([^/]+)\/\*$/.exec(pattern);
      if (!match) continue;
      const host = match[1].replace(/^\*\./, '').toLowerCase();
      if (!host || host.includes('*')) continue;
      const base = siteBaseOf(host);
      if (base) hosts.add(base);
    }
  }
  return Array.from(hosts).sort();
}

/**
 * 是否该由 scout 请求注入主链：规则 A/B 命中，且不在静态清单里。
 * 纯函数——scout 内容脚本与后台复核共用同一条判据，两边不会漂。
 */
export function shouldScoutInject(
  host: string,
  manifest?: ScoutManifestLike | null,
): boolean {
  const base = siteBaseOf(host);
  if (!base) return false;
  if (staticScoutHosts(manifest).includes(base)) return false;
  return isJavdbMirror(host) || isBusFamily(host);
}