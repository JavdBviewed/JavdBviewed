/**
 * @file siteDataSourceApply.ts
 * @description 3.0 site-data 下行回写：把服务端确认的 subscription / discovery-edge /
 * discovery-state 记录映射到本地 sourceSubscriptions / sourceWorks。
 *
 * 口径：
 * - 只处理接收层判定为 save 的记录（云端 revision 更高或本地无记录）；本地记录 revision
 *   更高时接收层已按五规则跳过，这里不会覆盖；
 * - 订阅自身保存 revision，若本地订阅 revision 高于云端记录 revision，保留本地；
 * - 写本地走 sourceCloudDownlinkStore 的直存函数，不触发上行写钩子，避免拉→写→推回环；
 * - 单条解析/写入失败只跳过该条，不抛错、不整批回滚；旧数据缺字段按缺省值处理。
 */
import type { JcsValue } from '@javdb/sync-protocol';
import type { SiteDataRecord } from '../../shared/protocols/siteDataPartition';
import { actorKey, type ActorRef, type SourceDiscoveredWork, type SourceSubscription } from '../../shared/protocols/sourceSubscription';
import { siteMovieKey, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import { readDiscoveryChoices } from '../sourceSubscriptions/state';
import {
  readSourceSubscriptionDirect,
  writeSourceDiscoveryDirect,
  writeSourceSubscriptionDirect,
} from '../../platform/storage/sourceCloudDownlinkStore';

const DOWNLINK_KIND_ORDER: Partial<Record<string, number>> = {
  subscription: 0,
  'discovery-edge': 1,
  'discovery-state': 2,
};

function isPlainObject(value: unknown): value is Record<string, JcsValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface ParsedSiteRef {
  siteId: string;
  kind: string;
  externalId: string;
}

function parseSiteRef(value: unknown): ParsedSiteRef | undefined {
  if (!Array.isArray(value) || value.length !== 5 || value[0] !== 'site' || value[1] !== 1) return undefined;
  const siteId = value[2];
  const kind = value[3];
  const externalId = value[4];
  if (typeof siteId !== 'string' || !siteId || typeof kind !== 'string' || typeof externalId !== 'string' || !externalId) return undefined;
  return { siteId, kind, externalId };
}

function parseActorRef(value: unknown): ActorRef | undefined {
  const ref = parseSiteRef(value);
  if (!ref || ref.kind !== 'actor') return undefined;
  return { siteId: ref.siteId, kind: 'actor', externalId: ref.externalId };
}

function parseMovieRef(value: unknown): SiteMovieRef | undefined {
  const ref = parseSiteRef(value);
  if (!ref || ref.kind !== 'movie') return undefined;
  return { siteId: ref.siteId, kind: 'movie', externalId: ref.externalId };
}

/** subscription 键成员：[actorSiteRef, 'new-works']。 */
function subscriptionKeyActorRef(members: readonly JcsValue[]): ActorRef | undefined {
  if (members.length !== 2 || members[1] !== 'new-works') return undefined;
  return parseActorRef(members[0]);
}

/** discovery 键成员：[movieSiteRef, subscriptionKey]，subscriptionKey 再取 actorSiteRef。 */
function discoveryKeyParts(members: readonly JcsValue[]): { movieRef: SiteMovieRef; actorRef: ActorRef } | undefined {
  if (members.length !== 2) return undefined;
  const movieRef = parseMovieRef(members[0]);
  const subKey = members[1];
  if (!movieRef || !Array.isArray(subKey) || subKey.length !== 4 || subKey[0] !== 'subscription' || subKey[1] !== 1) return undefined;
  const actorRef = parseActorRef(subKey[2]);
  if (!actorRef) return undefined;
  return { movieRef, actorRef };
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

async function applySubscriptionRecord(record: SiteDataRecord, now: number): Promise<boolean> {
  const members = record.key.members;
  if (members.length !== 2) return false;
  const ref = subscriptionKeyActorRef(members);
  if (!ref) return false;
  const key = actorKey(ref);
  let wrote = false;
  await writeSourceSubscriptionDirect(key, previous => {
    // 本地订阅 revision 更高：保留本地，不用较旧云端记录覆盖。
    if (previous && previous.revision > record.revision) return undefined;
    if (record.deleted) {
      if (!previous) return undefined;
      if (!previous.enabled && previous.removedAt !== undefined) return undefined;
      wrote = true;
      return {
        ...previous,
        enabled: false,
        removedAt: previous.removedAt ?? now,
        revision: Math.max(previous.revision, record.revision),
        updatedAt: now,
      };
    }
    if (!isPlainObject(record.payload)) return undefined;
    const payload = record.payload;
    const enabled = typeof payload['enabled'] === 'boolean' ? payload['enabled'] : previous?.enabled ?? false;
    const displayName = typeof payload['displayName'] === 'string' && payload['displayName'].trim().length > 0
      ? payload['displayName']
      : undefined;
    const subscribedAt = positiveInteger(payload['subscribedAt']);
    const url = previous?.url ?? '';
    const name = displayName ?? previous?.name ?? ref.externalId;
    const createdAt = previous?.createdAt ?? subscribedAt ?? now;
    const revision = Math.max(previous?.revision ?? 0, record.revision);
    const next: SourceSubscription = {
      key,
      schemaVersion: 1,
      ref,
      name,
      url,
      revision,
      enabled,
      createdAt,
      updatedAt: now,
      ...(enabled ? {} : previous?.removedAt !== undefined ? { removedAt: previous.removedAt } : {}),
      ...(previous?.lastCheckedAt !== undefined ? { lastCheckedAt: previous.lastCheckedAt } : {}),
      ...(previous?.scan && previous.url === url ? { scan: structuredClone(previous.scan) } : {}),
    };
    wrote = true;
    return next;
  });
  return wrote;
}

async function applyDiscoveryEdgeRecord(record: SiteDataRecord, now: number): Promise<boolean> {
  const parts = discoveryKeyParts(record.key.members);
  if (!parts) return false;
  const { movieRef, actorRef } = parts;
  const subscriptionKey = actorKey(actorRef);
  const workKey = siteMovieKey(movieRef);

  if (record.deleted) {
    let changed = false;
    await writeSourceDiscoveryDirect(workKey, previous => {
      if (!previous || !previous.sources.some(source => source.subscriptionKey === subscriptionKey)) return undefined;
      const sources = previous.sources.filter(source => source.subscriptionKey !== subscriptionKey);
      changed = true;
      if (sources.length === 0) return null;
      return { ...previous, sources, updatedAt: now };
    });
    return changed;
  }

  // 旧云端数据可能缺 payload 字段；缺 firstDiscoveredAt 用当前时间，其它字段不作硬性要求。
  const payload = isPlainObject(record.payload) ? record.payload : {};
  const discoveredAt = positiveInteger(payload['firstDiscoveredAt']) ?? now;
  const subscription = await readSourceSubscriptionDirect(actorRef);
  const sourceName = subscription?.name ?? actorRef.externalId;

  let wrote = false;
  await writeSourceDiscoveryDirect(workKey, previous => {
    const source = { subscriptionKey, ref: actorRef, name: sourceName, discoveredAt };
    wrote = true;
    if (previous) {
      const existing = previous.sources.find(item => item.subscriptionKey === subscriptionKey);
      const sources = existing
        ? previous.sources.map(item => item.subscriptionKey === subscriptionKey ? { ...item, name: sourceName } : item)
        : [...previous.sources, source];
      return { ...previous, sources, updatedAt: now };
    }
    const movie: SourceDiscoveredWork['movie'] = {
      ref: movieRef,
      sourceUrl: '',
      localeHint: 'und',
      fields: {},
    };
    return {
      key: workKey,
      schemaVersion: 1,
      movie,
      sources: [source],
      discoveredAt,
      updatedAt: now,
      isRead: false,
      isHidden: false,
      stateRevision: 0,
    };
  });
  return wrote;
}

async function applyDiscoveryStateRecord(record: SiteDataRecord, now: number): Promise<boolean> {
  const members = record.key.members;
  if (members.length !== 2) return false;
  const workKey = members[0];
  if (!Array.isArray(workKey) || workKey.length !== 3 || workKey[0] !== 'work' || workKey[1] !== 1) return false;
  const movieRef = parseMovieRef(workKey[2]);
  if (!movieRef) return false;
  const dimension = members[1];
  if (dimension !== 'read' && dimension !== 'hidden') return false;
  if (record.deleted || !isPlainObject(record.payload)) return false;
  const value = record.payload['value'];
  if (typeof value !== 'boolean') return false;

  const field: 'isRead' | 'isHidden' = dimension === 'read' ? 'isRead' : 'isHidden';
  const key = siteMovieKey(movieRef);
  let wrote = false;
  await writeSourceDiscoveryDirect(key, previous => {
    if (!previous) return undefined;
    const choices = readDiscoveryChoices(previous);
    if (previous[field] === value && Object.hasOwn(choices, field) && choices[field] === value) return undefined;
    const revision = Number.isSafeInteger(previous.stateRevision) ? previous.stateRevision : 0;
    const next: SourceDiscoveredWork = {
      ...previous,
      [field]: value,
      stateChoices: { ...choices, [field]: value },
      stateRevision: revision + 1,
      updatedAt: now,
    };
    wrote = true;
    return next;
  });
  return wrote;
}

/**
 * 应用一批已由接收层保存的 site-data 记录到本地订阅/发现 store。
 * 调用方只应传入五规则判定为 save 的记录；本函数按 subscription → discovery-edge →
 * discovery-state 顺序处理，单条失败吞掉并继续，返回成功应用条数。
 */
export async function applySiteDataDownlinkRecords(records: readonly SiteDataRecord[], now: number = Date.now()): Promise<number> {
  const relevant = records
    .filter(record => DOWNLINK_KIND_ORDER[record.kind] !== undefined)
    .map((record, index) => ({ record, index }))
    .sort((a, b) => {
      const kindDiff = (DOWNLINK_KIND_ORDER[a.record.kind] ?? 0) - (DOWNLINK_KIND_ORDER[b.record.kind] ?? 0);
      return kindDiff !== 0 ? kindDiff : a.index - b.index;
    })
    .map(item => item.record);
  let applied = 0;
  for (const record of relevant) {
    try {
      let changed: boolean;
      if (record.kind === 'subscription') changed = await applySubscriptionRecord(record, now);
      else if (record.kind === 'discovery-edge') changed = await applyDiscoveryEdgeRecord(record, now);
      else changed = await applyDiscoveryStateRecord(record, now);
      if (changed) applied += 1;
    } catch {
      // 单条记录失败不影响同批其它记录，也不回滚接收层已落盘的记录。
    }
  }
  return applied;
}
