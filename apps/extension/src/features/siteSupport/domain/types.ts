import type { SourceIdentityEvidence, SourceIdentityFact } from '../../../shared/protocols/sourceIdentity';
/**
 * @file types.ts
 * @description 站点页快照与当前页面 DOM 绑定的边界类型
 * @module features/siteSupport
 */
import type { MagnetResult } from '../../magnets/domain/types';
import type { SourceEntity } from '../../../shared/protocols/sourceMovie';
import type { ContentFilterSiteProfile } from '../../../types';
/** 站点标识由注册表扩展，不限定为当前三个品牌。 */
export type SiteId = string;
export interface SiteEntityRef {
  siteId: SiteId;
  kind: 'movie' | 'actor' | 'series' | 'maker' | 'publisher' | 'director' | 'genre';
  externalId: string;
}
export interface SiteRoute {
  kind: 'list' | 'detail' | 'actor' | 'collection';
  mainId: string;
}
export interface SiteContext {
  siteId: SiteId;
  origin: string;
  /** 页面 URL 不含查询串和片段；此结构不是云同步请求。 */
  url: string;
  locale: string;
  pageInstanceId: string;
  route: SiteRoute;
  /** 由注册表按适配器能力位注入：详情页进入即自动录入已浏览。 */
  autoRecordViewedOnDetail?: boolean;
  /** 由注册表按适配器声明注入：内容过滤引擎的站点 DOM 形态（选择器知识留在适配层）。 */
  contentFilterProfile?: ContentFilterSiteProfile;
  /** 由注册表按适配器能力位注入：站点仅有白天形态，注入面板固定跟随白天主题。 */
  panelLightTheme?: boolean;
}
export interface PageField<T> {
  value: T;
  coverage: 'complete' | 'partial';
}
export interface MovieSnapshot {
  ref: SiteEntityRef;
  url: string;
  code?: { raw: string; normalized: string };
  identityFacts?: SourceIdentityFact[];
  title?: PageField<string>;
  coverUrl?: PageField<string>;
  releaseDate?: PageField<string>;
  durationMinutes?: PageField<number>;
  actors?: PageField<SourceEntity[]>;
  directors?: PageField<SourceEntity[]>;
  makers?: PageField<SourceEntity[]>;
  publishers?: PageField<SourceEntity[]>;
  series?: PageField<SourceEntity[]>;
  genres?: PageField<SourceEntity[]>;
}
interface ContentSnapshot {
  context: SiteContext;
  subject?: SiteEntityRef;
  movies: MovieSnapshot[];
  /** 单页卡片不代表完整收藏，也不表达来源删除。 */
  coverage: 'partial';
}
export type PageSnapshot =
  | (ContentSnapshot & { kind: 'list' | 'actor' | 'collection' })
  | (ContentSnapshot & { kind: 'detail'; movies: [MovieSnapshot] })
  | { kind: 'unsupported'; reason: 'invalid-url' | 'unregistered-origin' | 'ambiguous-origin' | 'unsupported-route' | 'missing-content' };
export interface MovieBinding {
  ref: SiteEntityRef;
  root: Element;
  link?: HTMLAnchorElement;
  badgeHost?: Element;
  /** 列表封面悬停预览的挂载宿主（站点原生封面容器）；缺省表示该站点不提供预览宿主。 */
  previewHost?: Element;
  /** 仅供旧记录读取兼容，不替代来源身份，不进入同步。 */
  legacyRecordId?: string;
}
export interface NativeMagnetBinding {
  root: Element;
  /** Read the current native table. DOM and results never enter source metadata. */
  read(): MagnetResult[];
}
export interface PageBindings {
  actor?: { name: string; host: Element };
  nativeMagnets?: NativeMagnetBinding;
  /** 当前页可过滤的卡片集合及搜索页豁免；DOM布局不进入持久快照。 */
  list?: { root: Element; filterExempt: boolean };
  movies: MovieBinding[];
  nextPage?: HTMLAnchorElement;
}
export interface SitePage {
  snapshot: PageSnapshot;
  bindings: PageBindings;
}
export interface SiteAdapter {
  readonly siteId: SiteId;
  /** 声明式能力位：进入作品详情页即自动录入「已浏览」；缺省关闭，仅显式声明的站点生效。 */
  readonly autoRecordViewedOnDetail?: boolean;
  /** 声明式能力位：站点仅有白天形态（如 JavBus），注入面板强制白天主题；缺省关闭，面板保持跟随浏览器主题。 */
  readonly panelLightTheme?: boolean;
  /** 声明式内容过滤形态：卡片标题/番号/详情容器的站点选择器；缺省不装配关键词过滤。 */
  readonly contentFilterProfile?: ContentFilterSiteProfile;
  /** Only registered, independently validated facts may produce an edition class. */
  identityClass?(identity: SourceIdentityEvidence, subject: SiteEntityRef): string | undefined;
  /** 经后台验证后可序列化执行的原生布局入口；必须自包含且复核URL。 */
  refreshListLayout?(expectedUrl: string): boolean;
  /** 可选的收藏只读分页身份；不包含页码，不授权原站写入。 */
  collectionIdentity?(url: URL): string | null;
  classifyRoute(url: URL): SiteRoute | null;
  parse(context: SiteContext, document: Document): SitePage;
  resolveEntityRef?(url: URL): SiteEntityRef | null;
  /** 可选的只读变化观察；初始非内容页不启动。 */
  observe?(context: SiteContext, document: Document, initial: SitePage, onPage: (page: SitePage) => void): () => void;
}
export interface SiteRegistration {
  adapter: SiteAdapter;
  /** 精确 origin，包含显式配置的镜像；禁止子串匹配。 */
  origins: readonly string[];
}
export function unsupportedPage(reason: Extract<PageSnapshot, { kind: 'unsupported' }>['reason']): SitePage {
  return { snapshot: { kind: 'unsupported', reason }, bindings: { movies: [] } };
}
