/** 已确认成员的只读资料投影；不作为身份证明，也不写回来源。 */
import type { SiteMovieRecord, SiteMovieRef } from './siteMovie';
import type { SourceField, SourceFieldName, SourceMovieHead } from './sourceMovie';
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
  basis: 'same-source' | 'explicit-legacy' | 'proven-identity' | 'explicit-source';
  members: SiteMovieRef[];
  sourceCount: number;
  fields: SourceProjectedFields;
}

/** 本机只读查询边界；不作为Cloud协议或持久化字段。 */
export const SOURCE_IDENTITY_SUBJECT_LIMIT = 64;
export const SOURCE_IDENTITY_BUCKET_LIMIT = 4096;
export interface SourceIdentityReader {
  readSubject(ref: SiteMovieRef): Promise<{ heads: SourceMovieHead[]; state?: SiteMovieRecord }>;
  findCode(scheme: string, code: string): Promise<SourceMovieHead[]>;
}
export type SourceAutomaticMemberReader = (anchor: SourceMovieHead, reader: SourceIdentityReader) => Promise<{ members: SiteMovieRef[]; heads: SourceMovieHead[] }>;

export interface SourceWorkGroupReader extends SourceIdentityReader {
  findSourceTarget(ref: SiteMovieRef): Promise<SiteMovieRecord[]>;
}
export interface SourceWorkGroup {
  roots: SiteMovieRef[];
  subjects: SiteMovieRef[];
  heads: SourceMovieHead[];
}
export type SourceWorkGroupResolver = (ref: SiteMovieRef, reader: SourceWorkGroupReader) => Promise<SourceWorkGroup>;
