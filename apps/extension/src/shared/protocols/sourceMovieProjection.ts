/** 已确认成员的只读资料投影；不作为身份证明，也不写回来源。 */
import type { SiteMovieRef } from './siteMovie';
import type { SourceField, SourceFieldName } from './sourceMovie';
export interface SourceFieldOrigin {
  key: string; ref: SiteMovieRef; sourceUrl: string; localeHint: string; coverage: SourceField['coverage'];
}
export interface SourceFieldCandidate {
  value: SourceField['value']; coverage: SourceField['coverage']; sources: SourceFieldOrigin[];
}
export interface SourceProjectedField {
  selected: SourceFieldCandidate; candidates: SourceFieldCandidate[]; hasDifferences: boolean;
}
export type SourceProjectedFields = Partial<Record<SourceFieldName, SourceProjectedField>>;
export interface SourceMovieProjection {
  anchorKey: string;
  basis: 'same-source' | 'explicit-legacy';
  members: SiteMovieRef[];
  sourceCount: number;
  fields: SourceProjectedFields;
}
