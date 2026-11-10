/** Resolve each original subject independently; unknown evidence cannot hide code counterevidence. */
import { siteMovieKey, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../shared/protocols/sourceMovie';
import type { SourceIdentityResolution } from '../../shared/protocols/sourceIdentity';
export function resolveSourceIdentity(ref: SiteMovieRef, heads: SourceMovieHead[], profile: (head: SourceMovieHead) => string | undefined): SourceIdentityResolution {
  const keys = new Set<string>();
  if (heads.length > 64) throw new Error('来源身份依据超出本次核对范围');
  for (const head of heads) {
    if (siteMovieKey(head.ref) !== siteMovieKey(ref) || keys.has(head.key)) throw new Error('来源身份依据不匹配');
    keys.add(head.key);
  }
  const current = heads.filter(head => head.identity !== undefined);
  const observations = current.length;
  if (!observations) return { status: 'unknown', reason: 'missing', observations };
  const codes = new Set(current.filter(head => head.identity!.code !== null).map(head => JSON.stringify([head.identity!.scheme,head.identity!.code])));
  if (codes.size > 1) return { status: 'conflict', reason: 'code', observations };
  const knownCode = current.find(head => head.identity!.code !== null)?.identity!.code;
  // Old heads cannot establish a proof, but a stored complete contradictory code still blocks one.
  if (knownCode && heads.some(head => !head.identity && head.fields.code?.coverage === 'complete' && head.fields.code.value !== knownCode)) {
    return { status: 'conflict', reason: 'code', observations };
  }
  if (current.some(head => head.identity!.code === null)) return { status: 'unknown', reason: 'code', observations };
  const editions = new Set(current.map(profile).filter((value): value is string => typeof value === 'string' && value.length > 0));
  if (editions.size > 1) return { status: 'conflict', reason: 'edition', observations };
  if (!editions.size) return { status: 'unknown', reason: 'proof', observations };
  const identity = current[0].identity!;
  return { status: 'proven', scheme: identity.scheme, code: identity.code!, edition: [...editions][0], observations };
}
export function sameProvenWork(left: SourceIdentityResolution, right: SourceIdentityResolution): boolean {
  return left.status === 'proven' && right.status === 'proven' && left.scheme === right.scheme && left.code === right.code && left.edition === right.edition;
}
