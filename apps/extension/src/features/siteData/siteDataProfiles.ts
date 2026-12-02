/**
 * @file siteDataProfiles.ts
 * @description 出站 profile 名与版别身份事实映射：profile 名恒等于 siteId，每站一个 factId，
 *   取值只允许「采集层实测到的取值 ∪ none」，读不到发 `none` 而不是空数组。
 * @module features/siteData
 *
 * 为什么要有这一处（用户 2026-12-02 定的三条口径）：
 *  - **profile 名 = siteId**：写钩子一直这么发（原来在 siteDataWriteHook.ts 里内联），云端注册表
 *    （JavdBviewed-Cloud internal/httpapi/site_data_planner.go 的 sdEvidenceProfiles）是另一份写死的表。
 *    两端各写一遍、没有任何测试钉过——云端若改名，扩展全线 409 unregistered-profile。这里把耦合
 *    收成一处可导入的函数，跨端向量 tests/fixtures/siteDataProfileVectors.json 两端共读逐字核对。
 *  - **读不到必须显式发 `none`**：云端 sdEditionClassFromFacts 只在事实数组**恰好 1 项**时才判版本，
 *    空数组永远 unknown（-jp / -C 这类版本区分因此从来不会生效）。所以「这次没采到版别证据」是一个
 *    取值，不是一个空集合。
 *  - **不发明取值**：factId 与取值集合的来源是采集层的实测读数，见向量文件 evidence 字段里每条
 *    `文件:行`。新站点/新取值必须先有采集层生产者，再把值加进向量文件，两端用例才会绿。
 *
 * 与云端的一致性由两条用例钉住（任何一端改名当场红）：
 *  - 扩展 tests/extension/siteDataProfileVectors.test.ts：本表 + 真写钩子出站值 === 向量；
 *  - 云端 internal/httpapi/site_data_profile_vectors_test.go：sdEvidenceProfiles === 向量。
 */
import type { SourceIdentityFact } from '../../shared/protocols/sourceIdentity';

/** 「这次采集没有版别证据」的显式取值；云端把它解释为 unknown，绝不解释成普通版。 */
export const SITE_DATA_PROFILE_NONE_VALUE = 'none';

/**
 * profile 名：恒等于 siteId（口径 1）。
 * 做成函数而不是让调用点直接写 head.ref.siteId，是为了让向量用例能钉这一个点——
 * 将来任何一端想加后缀/版本号，都会先在这里被对照表咬住。
 */
export function siteDataProfileName(siteId: string): string {
  return siteId;
}

/** 单站版别事实规则：一个 factId + 采集层今天真能产出的取值（不含 none，none 由本模块补）。 */
export interface SiteProfileFactRule {
  /** 已注册语义名，必须与云端 sdEvidenceProfiles[profile].FactID 逐字一致。 */
  factId: string;
  /** 采集层实测取值集合的出处（证据串，只给人看，不参与判定）。 */
  origin: string;
}

/**
 * 每站一个 factId。表键 = siteId = profile 名。
 * 只登记有 movie code/und 观察的站点；stripchat 在 domain/dataKinds.ts 登记为空集，
 * 不产 movie 观察，因此不在这里出现（发了也是云端 409 unregistered-profile）。
 */
export const SITE_DATA_PROFILE_FACTS: Readonly<Record<string, SiteProfileFactRule>> = {
  // javbusIdentity.ts:9 的正则只接受 var uc = ([01]);，故实测取值只有 '0'/'1'，其余四条分支是读不到。
  javbus: { factId: 'javbus.uc', origin: 'features/siteSupport/adapters/javbusIdentity.ts:15' },
  // missavIdentity.ts:39 只在 canonical slug 以 -uncensored-leak 结尾时产出 'uncensored'。
  missav: { factId: 'missav.edition', origin: 'features/siteSupport/adapters/missavIdentity.ts:39' },
  // javdb 适配器全文没有任何 identityFacts 写入点（实测 grep 命中 0）：
  // 这里登记的是**空版别槽**——唯一合法出站值是 none，云端因此永远投 unknown。
  // 要让 javdb 能判版本，必须先在采集层加生产者，再把取值加进向量文件与本表。
  javdb: { factId: 'javdb.edition', origin: 'features/siteSupport/adapters/javdb.ts（无 identityFacts 写入点）' },
};

/** 该站点的注册 factId；未登记的站点返回 undefined（出站就不该带版别事实）。 */
export function siteDataProfileFactId(siteId: string): string | undefined {
  return SITE_DATA_PROFILE_FACTS[siteId]?.factId;
}

/**
 * code/und 观察的 identityFacts：恒 1 项，采不到发 `[[factId, "none"]]`。
 * 未登记版别事实的站点返回空数组——那种 profile 云端也没注册，409 在判定之前就该发生。
 * 事实名按注册 factId 精确取，采集层给的多余事实名不带出去（同一 factId 多项在云端会排序去重失败）。
 */
export function siteDataIdentityFacts(
  siteId: string,
  facts: readonly SourceIdentityFact[] | undefined,
): [string, string][] {
  const rule = SITE_DATA_PROFILE_FACTS[siteId];
  if (!rule) return [];
  const hit = facts?.find(fact => fact.name === rule.factId);
  return [[rule.factId, hit ? hit.value : SITE_DATA_PROFILE_NONE_VALUE]];
}
