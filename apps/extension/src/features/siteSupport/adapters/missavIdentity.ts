/**
 * @file missavIdentity.ts
 * @description MissAV 来源身份版别证据：只读已核实的 canonical slug 变体后缀，绝不按标题/番号猜测
 * @module features/siteSupport
 *
 * 完整 slug 是来源身份（见 missav.ts 文件头约定）。实勘的 MissAV 详情页没有逐作品版别声明字段
 * （发行日期/番号/标题/女优/男优/类型/导演/標籤，见 research/extension-automatic-identity/missav-detail-structure.json），
 * 唯一已核实的版别线索是 `-uncensored-leak` 变体（onlineAvailability 既有的无码镜像约定）。
 * 完整 slug 归一化不出番号（`abc-001-uncensored-leak` 归一化为 null，仅 `abc-001` 得 `ABC-001`），
 * 因此版别证据挂在完整 slug 变体上，而非番号：仅当 canonical/subject slug 以 `-uncensored-leak`
 * 结尾时产出 `missav.edition=uncensored` 事实；基础 slug 与 `-chinese-subtitle` 等语言/字幕变体
 * 一律不产出版别事实，身份保持 unknown，不伪造（规约 Bad case：不去 URL 后缀、不把未标注片当标准版）。
 * canonical 必须与页面同源且无 query/hash（与 missavDetail/parseCard 的 origin 校验同一口径）；
 * 异域 canonical（如 evil.example 注入）一律不采信，防止伪造版别证据。
 */
import type { SiteEntityRef } from '../domain/types';
import type { SourceIdentityEvidence, SourceIdentityFact } from '../../../shared/protocols/sourceIdentity';

const locales = 'cn|en|ja|ko|ms|th|de|fr|vi|id|fil|pt';
// 与 missav.ts 的 moviePath 同一口径：仅取 locale 后的单个 slug 段，dm 前缀可选。
const mainIdPattern = new RegExp(`^/(?:dm[0-9]+/)?(?:${locales})/([a-z0-9][a-z0-9._-]{0,511})/?$`);
const UNCENSORED_VARIANT = '-uncensored-leak';

function canonicalMainId(canonical: string, origin: string): string | null {
  try {
    const url = new URL(canonical);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    // 与页面同源才采信：canonical 是页面声明，异域声明不能为当前来源身份作证。
    if (url.origin !== origin) return null;
    const match = mainIdPattern.exec(url.pathname);
    return match ? match[1] : null;
  } catch { return null; }
}

/** 读取 canonical 声明的来源身份版别事实；读作数据，不执行任何脚本。提取不到返回空数组。 */
export function readMissavIdentityFacts(document: Document, origin: string): SourceIdentityFact[] {
  const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href');
  if (!canonical) return [];
  const mainId = canonicalMainId(canonical, origin);
  if (!mainId || !mainId.endsWith(UNCENSORED_VARIANT)) return [];
  return [{ name: 'missav.edition', value: 'uncensored' }];
}

/** 仅在版别证据挂在当前作品的完整无码变体 slug 上时给出版别，否则 undefined。 */
export function missavIdentityClass(identity: SourceIdentityEvidence, subject: SiteEntityRef): string | undefined {
  if (subject.siteId !== 'missav' || subject.kind !== 'movie') return undefined;
  if (identity.scheme !== 'av-catalog' && identity.scheme !== 'fc2-ppv') return undefined;
  // 版别必须绑定当前作品的完整 slug；跨变体去后缀会互相覆盖（design MissAV 章节），故直接读 subject slug。
  if (!subject.externalId.endsWith(UNCENSORED_VARIANT)) return undefined;
  if (identity.facts.length !== 1 || identity.facts[0].name !== 'missav.edition') return undefined;
  return identity.facts[0].value === 'uncensored' ? 'catalog-uncensored' : undefined;
}
