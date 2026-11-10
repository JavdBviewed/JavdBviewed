/** 只对已确认成员的当前字段选择显示；不按站点、时钟或重复次数投票。 */
import { SOURCE_FIELD_NAMES, type SourceEntity, type SourceField, type SourceMovieHead } from '../../shared/protocols/sourceMovie';
import type { SourceFieldCandidate, SourceProjectedFields } from '../../shared/protocols/sourceMovieProjection';
const encoder = new TextEncoder();
export function compareSourceKeys(a: string, b: string): number {
  const left = encoder.encode(a), right = encoder.encode(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i] - right[i];
  return left.length - right.length;
}
const entityKey = (entity: SourceEntity) => JSON.stringify([entity.ref.siteId, entity.ref.kind, entity.ref.externalId, entity.name, entity.url]);
function normalizedValue(value: SourceField['value']): SourceField['value'] {
  return Array.isArray(value) ? structuredClone(value).sort((a,b) => compareSourceKeys(entityKey(a),entityKey(b))) : value;
}
function valueKey(value: SourceField['value']): string {
  return JSON.stringify(Array.isArray(value) ? value.map(entity => [entity.ref.siteId,entity.ref.kind,entity.ref.externalId,entity.name,entity.url]) : value);
}
export function projectSourceFields(heads: SourceMovieHead[]): SourceProjectedFields {
  if (new Set(heads.map(head => head.key)).size !== heads.length) throw new Error('来源资料存在重复当前版本');
  const fields: SourceProjectedFields = {};
  for (const name of SOURCE_FIELD_NAMES) {
    const values = new Map<string, SourceFieldCandidate>();
    for (const head of heads) {
      const field = head.fields[name];if (!field) continue;
      const value = normalizedValue(field.value), key = valueKey(value);
      let candidate = values.get(key);
      if (!candidate) { candidate = { value, coverage: field.coverage, sources: [] };values.set(key,candidate); }
      if (field.coverage === 'complete') candidate.coverage = 'complete';
      if (!candidate.sources.some(source => source.key === head.key)) candidate.sources.push({ key: head.key, ref: structuredClone(head.ref), sourceUrl: head.sourceUrl, localeHint: head.localeHint, coverage: field.coverage });
    }
    for (const candidate of values.values()) candidate.sources.sort((a,b) => compareSourceKeys(a.key,b.key));
    const rankKey = (candidate: SourceFieldCandidate) => candidate.sources.find(source => source.coverage === candidate.coverage)?.key ?? '';
    const candidates = [...values.values()].sort((a,b) => Number(b.coverage === 'complete') - Number(a.coverage === 'complete') || compareSourceKeys(rankKey(a),rankKey(b)));
    const selected = candidates[0];
    if (selected) fields[name] = { selected, candidates, hasDifferences: candidates.length > 1 };
  }
  return fields;
}
