import { normalizeVideoCodeCandidate } from '../../../shared/utils/videoCodeExtractor';
import type { SiteEntityRef } from '../domain/types';
/** Read the declarative data block attached to the current JavBus movie, never execute it. */
import type { SourceIdentityEvidence, SourceIdentityFact } from '../../../shared/protocols/sourceIdentity';
export function readJavbusIdentityFacts(document: Document, coverUrl: string | undefined): SourceIdentityFact[] {
  if (!coverUrl) return [];
  const scripts = [...document.scripts].map(script => script.textContent ?? '').filter(text => /\b(?:var|let|const)\s+uc\b/.test(text));
  if (scripts.length !== 1 || scripts[0].length > 8192) return [];
  const match = /^\s*var\s+gid\s*=\s*[1-9][0-9]{0,17}\s*;\s*var\s+uc\s*=\s*([01])\s*;\s*var\s+img\s*=\s*(['"])([^'"\\\r\n]+)\2\s*;\s*$/.exec(scripts[0]);
  if (!match) return [];
  try {
    const image = new URL(match[3], coverUrl);
    if (!/^https?:$/.test(image.protocol) || image.username || image.password || image.href !== new URL(coverUrl).href) return [];
  } catch { return []; }
  return [{ name: 'javbus.uc', value: match[1] }];
}
export function javbusIdentityClass(identity: SourceIdentityEvidence, subject: SiteEntityRef): string | undefined {
  const code = normalizeVideoCodeCandidate(subject.externalId, { allowStandaloneFc2Number: false });
  if (subject.siteId !== 'javbus' || subject.kind !== 'movie' || !code || identity.code !== code
      || identity.scheme !== (code.startsWith('FC2-') ? 'fc2-ppv' : 'av-catalog')) return undefined;
  if (!['av-catalog','fc2-ppv'].includes(identity.scheme) || identity.facts.length !== 1 || identity.facts[0].name !== 'javbus.uc') return undefined;
  return identity.facts[0].value === '0' ? 'catalog-censored' : identity.facts[0].value === '1' ? 'catalog-uncensored' : undefined;
}
