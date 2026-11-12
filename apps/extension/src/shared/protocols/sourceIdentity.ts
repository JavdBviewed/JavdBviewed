/** Local source evidence. Facts are preserved independently of installed site profiles. */
export interface SourceIdentityFact { name: string; value: string }
export interface SourceIdentityEvidence { scheme: string; code: string | null; facts: SourceIdentityFact[] }
export type SourceIdentityResolution =
  | { status: 'proven'; scheme: string; code: string; edition: string; observations: number }
  | { status: 'unknown'; reason: 'missing' | 'code' | 'proof'; observations: number }
  | { status: 'conflict'; reason: 'code' | 'edition'; observations: number };
/** 自动成组中被排除的矛盾主体；key 为来源主体键，供上层显式展示，不静默丢弃。 */
export interface SourceIdentityConflict { key: string; reason: 'code' | 'edition' }
const invalid = (): never => { throw new Error('来源身份依据无效'); };
const validText = (text: unknown, max: number): text is string => typeof text === 'string' && text.length > 0 && text.length <= max
  && !/[\u0000-\u001f\u007f]/.test(text) && Array.from(text).every(char => { const code = char.codePointAt(0)!;return code < 0xd800 || code > 0xdfff; });
export function parseSourceIdentity(value: unknown): SourceIdentityEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => !['scheme','code','facts'].includes(key)) || typeof row.scheme !== 'string'
      || !/^[a-z][a-z0-9-]{0,63}$/.test(row.scheme) || row.code !== null && !validText(row.code,128)
      || !Array.isArray(row.facts) || row.facts.length > 16) return invalid();
  const names = new Set<string>();
  const facts = row.facts.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
    const fact = raw as Record<string, unknown>;
    if (Object.keys(fact).some(key => !['name','value'].includes(key)) || typeof fact.name !== 'string'
        || !/^[a-z][a-z0-9.-]{0,63}$/.test(fact.name) || names.has(fact.name) || !validText(fact.value,512)) return invalid();
    names.add(fact.name);return { name: fact.name, value: fact.value };
  }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const result = { scheme: row.scheme, code: row.code as string | null, facts };
  if (new TextEncoder().encode(JSON.stringify(result)).length > 4096) return invalid();
  return result;
}
export function sourceIdentityTuple(value: SourceIdentityEvidence): unknown[] {
  const identity = parseSourceIdentity(value);
  return [identity.scheme, identity.code, identity.facts.map(fact => [fact.name,fact.value])];
}
