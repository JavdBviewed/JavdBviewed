/**
 * @file siteFieldComparison.ts
 * @description 番号库页「查一个番号，看各站分别记成什么」的读取段：按输入的番号读各站已保存的资料取值。
 *              整段只走两条现成消息：`SOURCE_MOVIE:QUERY` 拿到这一番号在各站的来源标识，
 *              再逐站 `SOURCE_MOVIE:PROJECT` 读这一站自己存下的取值；不新增消息、字段、存储键或开关。
 *
 *              为什么住在 Dashboard 这一侧（12-07）：这两条消息的发送方校验只认同扩展自己的
 *              Dashboard 顶层页面（`platform/browser/dashboardSender.ts` + 契约
 *              `.trellis/spec/frontend/site-source-projection.md` §3 第 8 条，既有锁
 *              `tests/extension/sourceProjectionSender.test.ts` 不许放宽）。上一版把这块接在原站
 *              详情页的折叠区上，实测第一条 QUERY 就被挡回「来源资料只能在扩展自己的界面里查看」，
 *              一次库读都不发生；搬到番号库页之后同一条链才读得出来。
 *
 *              同一番号在一次会话里只读一串（内存缓存，不落任何存储键），读失败不静默：
 *              抛出带原因的错误交给界面说明，界面上留重试入口。
 * @module apps/dashboard/components
 */
import { sendRuntimeMessage } from '../../../platform/browser/runtimeMessages';
import { sourcePublicUrl } from '../../../shared/protocols/sourceMovie';
import type { SourceMovieReadResponse, SourceMovieSummary } from '../../../shared/protocols/sourceMovieQuery';
import type { SourceFieldCandidate, SourceProjectedFields } from '../../../shared/protocols/sourceMovieProjection';
import { siteDisplayName } from '../../../shared/siteIdentity';

/** 一次查询最多并排读几站；超出只在界面上说明「还有几站没读」，不悄悄丢掉。 */
export const SITE_ROW_LIMIT = 8;
/** 整库检索沿用来源资料页的页长（协议上限 50）。 */
const QUERY_LIMIT = 25;

export interface SiteFieldRow {
  /** 站点标识，只作测试与排错定位；界面上只出现站点显示名。 */
  siteId: string;
  /** 站点显示名，唯一出口 `siteDisplayName()`，不在这里拼站点名。 */
  site: string;
  /** 这一站记成的标题；没读到为空串，由界面写成一句人话。 */
  title: string;
  actors: string;
  publisher: string;
  /** 封面只报存没存；要看得点一下，不自动加载原站图像。 */
  cover: string;
  /** 已核对过的公开封面地址，空串=没存或形状不对；界面只把它做成一个待点击的链接。 */
  coverUrl: string;
  /** 这一站这份资料自己的情况：并了几个来源、存的是完整值还是片段、最后一次保存。 */
  record: string;
  /** 单站读取失败的原因；有值时上面的取值一律为空，免得半截数据被当成事实。 */
  error: string;
}

export interface SiteFieldComparison {
  rows: SiteFieldRow[];
  /** 命中站点超过 `SITE_ROW_LIMIT` 时没读的那几站条数。 */
  omitted: number;
  /** 本次读取实际发出的消息条数（一条检索 + 每站一条读取），界面与用例都读这个数。 */
  requests: number;
}

/** 消息发送入口，形状与 `sendRuntimeMessage` 一致；用例注入替身来数消息。 */
export type SourceReadSender = <TResponse>(message: { type: string; [key: string]: unknown }) => Promise<TResponse>;

/**
 * 会话内缓存：键为规范化后的番号，随页面卸载消失，不落任何存储键。
 * 读失败同样占位——重复点查询不该反复撞同一堵墙；「重试」按钮清掉这一条再读。
 */
const sessionCache = new Map<string, Promise<SiteFieldComparison>>();

/** 让下一次查询重读：重试按钮用；不传番号=整张表清空。 */
export function clearSiteFieldComparison(code?: string): void {
  if (code === undefined) { sessionCache.clear(); return; }
  sessionCache.delete(normalizeCode(code));
}

export function normalizeCode(value: string): string {
  return value.trim().toLowerCase();
}

function failureReason(response: SourceMovieReadResponse | undefined): string {
  if (response && response.success === false && typeof response.error === 'string' && response.error.trim()) return response.error.trim();
  return '拓展没有回话，这一串读取没能完成';
}

/** 取这一站自己的取值：只认锚点来源标识命中的候选；全站唯一候选才回退，绝不拿别站的胜出值顶替。 */
function ownCandidate(fields: SourceProjectedFields, name: keyof SourceProjectedFields, key: string): SourceFieldCandidate | undefined {
  const field = fields[name];
  if (!field) return undefined;
  const mine = field.candidates.find(candidate => candidate.sources.some(source => source.key === key));
  return mine ?? (field.candidates.length === 1 ? field.candidates[0] : undefined);
}

function valueText(candidate: SourceFieldCandidate | undefined): string {
  const value = candidate?.value;
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(entity => entity.name.trim()).filter(Boolean).join('、');
  return '';
}

function coverageText(candidate: SourceFieldCandidate | undefined): string {
  if (!candidate) return '这一站没存标题';
  return candidate.coverage === 'complete' ? '存的是完整标题' : '存的是片段标题';
}

/** 合并口径说成一句人话；四种口径与来源资料比较面板同源，但不引用它的内部常量。 */
function basisText(basis: string, members: number): string {
  if (members > 1) {
    if (basis === 'proven-identity') return `认出来是同一部片，并了 ${members} 处资料`;
    if (basis === 'explicit-legacy' || basis === 'explicit-source') return `按你选的关联，并了 ${members} 处资料`;
    if (basis === 'same-source') return `同一来源的 ${members} 个页面版本`;
    return `并了 ${members} 个来源`;
  }
  return '只有这一站自己的记录';
}

function observedText(observedAt: number): string {
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0) return '最后一次保存时间不明';
  const date = new Date(observedAt);
  if (Number.isNaN(date.getTime())) return '最后一次保存时间不明';
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `最后保存 ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 同一站点可能存了多个页面语言版本；每站只取最近一次保存的那一份，钟点相同按来源标识定序。 */
function latestPerSite(items: readonly SourceMovieSummary[]): SourceMovieSummary[] {
  const chosen = new Map<string, SourceMovieSummary>();
  for (const item of items) {
    const previous = chosen.get(item.ref.siteId);
    if (!previous) { chosen.set(item.ref.siteId, item); continue; }
    const newer = item.observedAt > previous.observedAt
      || (item.observedAt === previous.observedAt && item.key < previous.key);
    if (newer) chosen.set(item.ref.siteId, item);
  }
  // 定序按标识的码序，不用 localeCompare：换台机器或换系统语言时并排顺序不该跟着变。
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...chosen.values()].sort((a, b) => order(a.ref.siteId, b.ref.siteId) || order(a.key, b.key));
}

async function readSiteRow(item: SourceMovieSummary, send: SourceReadSender): Promise<{ row: SiteFieldRow; used: number }> {
  const base = { siteId: item.ref.siteId, site: siteDisplayName(item.ref.siteId), title: '', actors: '', publisher: '', cover: '', coverUrl: '', record: '', error: '' };
  let response: SourceMovieReadResponse | undefined;
  try {
    response = await send<SourceMovieReadResponse>({ type: 'SOURCE_MOVIE:PROJECT', key: item.key });
  } catch {
    return { row: { ...base, error: '这一站的资料没能读出来，后台没有回话' }, used: 1 };
  }
  if (!response || response.success !== true || !('projection' in response)) return { row: { ...base, error: failureReason(response) }, used: 1 };
  const projection = response.projection;
  if (!projection) return { row: { ...base, error: '这一站的资料已经不在库里了' }, used: 1 };
  if (projection.anchorKey !== item.key) return { row: { ...base, error: '读回来的来源对不上这一站，这次先不用' }, used: 1 };
  const fields = projection.fields;
  const title = ownCandidate(fields, 'title', item.key);
  const actors = ownCandidate(fields, 'actors', item.key);
  const publisher = ownCandidate(fields, 'publishers', item.key) ?? ownCandidate(fields, 'makers', item.key);
  const cover = ownCandidate(fields, 'coverUrl', item.key);
  const conflicts = projection.conflicts && projection.conflicts.length ? ` · 有 ${projection.conflicts.length} 处对不上没并进来` : '';
  return {
    row: {
      ...base,
      title: valueText(title),
      actors: valueText(actors),
      publisher: valueText(publisher),
      cover: sourcePublicUrl(cover?.value) ? '存了封面' : '没存封面',
      coverUrl: sourcePublicUrl(cover?.value) ? String(cover?.value) : '',
      record: `${basisText(projection.basis, projection.members.length)} · ${coverageText(title)} · ${observedText(item.observedAt)}${conflicts}`,
    },
    used: 1,
  };
}

async function load(normalized: string, send: SourceReadSender): Promise<SiteFieldComparison> {
  let response: SourceMovieReadResponse | undefined;
  try {
    response = await send<SourceMovieReadResponse>({ type: 'SOURCE_MOVIE:QUERY', query: normalized, siteId: '', limit: QUERY_LIMIT });
  } catch {
    throw new Error('各站记录没能读出来，后台没有回话，可以重试');
  }
  if (!response || response.success !== true || !('page' in response)) throw new Error(`各站记录没能读出来：${failureReason(response)}`);
  const picked = latestPerSite(response.page.items);
  const read = await Promise.all(picked.slice(0, SITE_ROW_LIMIT).map(item => readSiteRow(item, send)));
  return { rows: read.map(entry => entry.row), omitted: Math.max(0, picked.length - SITE_ROW_LIMIT), requests: 1 + read.reduce((sum, entry) => sum + entry.used, 0) };
}

/**
 * 点一次查询的全部读数。失败一律抛出带原因的错误（界面负责留说明与重试入口），不返回半截成功。
 */
export function readSiteFieldComparison(code: string, send: SourceReadSender = sendRuntimeMessage): Promise<SiteFieldComparison> {
  const normalized = normalizeCode(code);
  const cached = sessionCache.get(normalized);
  if (cached) return cached;
  // 先挂缓存再动手发第一条消息：同一番号在一拍里被两处点到时，第二处必须撞上缓存而不是再发一串。
  const pending = normalized
    ? Promise.resolve().then(() => load(normalized, send))
    : Promise.reject(new Error('这一页没给出番号，没法比各站记录'));
  // 缓存里可能是一条已拒绝的 promise：这里挂个空 catch 只挡「未处理的拒绝」，返回值照原样给调用方。
  pending.catch(() => undefined);
  if (normalized) sessionCache.set(normalized, pending);
  return pending;
}
