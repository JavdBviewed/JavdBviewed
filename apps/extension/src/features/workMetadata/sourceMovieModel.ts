import { parseSourceIdentity, sourceIdentityTuple } from '../../shared/protocols/sourceIdentity';
/** @file sourceMovieModel.ts @description 同来源资料变化记录与完整字段保留 @module features/workMetadata */
import { SOURCE_FIELD_NAMES, sourceMovieKey, type SourceMovieHead, type SourceMovieInput } from '../../shared/protocols/sourceMovie';
/** 明确只代表本机采集次序，不把此revision或时钟当源站/跨设备全局版本。 */
export function advanceSourceMovie(previous: SourceMovieHead | undefined, input: SourceMovieInput, now: number): SourceMovieHead | undefined {
  if (!Number.isFinite(now) || now < 0) throw new Error('采集时间无效');
  const key = sourceMovieKey(input);
  if (previous && previous.key !== key) throw new Error('来源资料身份无效');
  const present = SOURCE_FIELD_NAMES.filter(name => input.fields[name]);
  if (!present.length && input.identity === undefined) return previous;
  const signatureFields = present.map(name => {
    const field = input.fields[name];
    const value = Array.isArray(field?.value)
      ? field.value.map(entity => [entity.ref.siteId, entity.ref.kind, entity.ref.externalId, entity.name, entity.url])
      : field?.value;
    return [name, value, field?.coverage];
  });
  const signature = JSON.stringify(input.identity === undefined ? signatureFields : [...signatureFields, ['identity', sourceIdentityTuple(input.identity)]]);
  if (previous?.signature === signature) return previous;
  if (previous && previous.revision >= Number.MAX_SAFE_INTEGER) throw new Error('来源资料版本超出范围');
  const fields = structuredClone(previous?.fields ?? {});
  for (const name of present) {
    const field = input.fields[name];
    if (field && !(fields[name]?.coverage === 'complete' && field.coverage === 'partial')) fields[name] = structuredClone(field);
  }
  return { key, schemaVersion: 1, ref: { ...input.ref }, sourceUrl: input.sourceUrl, localeHint: input.localeHint, fields,
    ...(input.identity !== undefined ? { identity: parseSourceIdentity(input.identity) } : previous?.identity ? { identity: structuredClone(previous.identity) } : {}),
    revision: (previous?.revision ?? 0) + 1, observedAt: now, signature };
}
