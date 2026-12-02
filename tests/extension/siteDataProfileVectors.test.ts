/**
 * @file siteDataProfileVectors.test.ts
 * @description profile 名字面 / factId 集合 / identityFacts 非空 的跨端向量对照（扩展侧）
 *
 * 唯一来源 = tests/fixtures/siteDataProfileVectors.json，云端
 * internal/httpapi/site_data_profile_vectors_test.go 与 site_data_profile_wire_test.go
 * 读的是**同一份文件**（不是副本）。本文件把向量喂进**真出站代码**：
 *  - profile 名：siteDataProfileName + 真写钩子 noteSourceHeadCaptured 的出站 evidence；
 *  - factId：siteDataIdentityFacts + 真写钩子出站；
 *  - identityFacts 永不为空数组（口径 2）；
 *  - 取值必须在向量登记集合内（向量与注册表的一致性由云端那两条咬住）。
 * 期望值一律来自向量文件，源码里不抄 profile 名/factId 字面量清单。
 * @module tests/extension
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JcsValue } from '@javdb/sync-protocol';
import {
  SITE_DATA_PROFILE_FACTS,
  SITE_DATA_PROFILE_NONE_VALUE,
  siteDataIdentityFacts,
  siteDataProfileFactId,
  siteDataProfileName,
} from '../../apps/extension/src/features/siteData/siteDataProfiles';

interface ValueVector {
  value: string;
  editionClass: string;
  origin: string;
  categories: string[];
  evidence: string[];
}
interface ProfileVector {
  profile: string;
  siteId: string | null;
  synthetic: boolean;
  evidenceKind: string;
  factId: string;
  factIdSource: string;
  collectedValues: string[];
  readFailurePaths: string[];
  values: ValueVector[];
}
interface ProfileVectors {
  kind: string;
  revision: string;
  noneValue: string;
  profileNameRule: string;
  coverage: { profiles: string[]; minProfiles: number; minEvidenceStrings: number; categories: string[] };
  profiles: ProfileVector[];
  unregistered: Array<{ item: string; decision: string; reason: string; evidence: string[] }>;
}

const FIXTURE_PATH = resolve(__dirname, '..', 'fixtures', 'siteDataProfileVectors.json');
const fx = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as ProfileVectors;
expect(fx.kind).toBe('site-profile-registration-vectors');

// 真写钩子：只替掉运行时上下文与发送器，observe 正文由生产代码算出来。
const capture = vi.hoisted(() => ({
  context: null as unknown,
  ops: [] as Record<string, unknown>[],
}));
vi.mock('../../apps/extension/src/features/siteData/siteDataRuntime', () => ({
  peekSiteDataRuntimeContext: () => capture.context,
  getSiteDataSenderForWrite: () => ({
    enqueueObserve: async (op: Record<string, unknown>) => {
      capture.ops.push(op);
      return { status: 'enqueued' as const, actionId: 'a', sampleSeq: 1, observationId: 'o' };
    },
  }),
  warmSiteDataRuntime: () => Promise.resolve(null),
  registerSiteDataReplayFlush: () => undefined,
}));

import { noteSourceHeadCaptured } from '../../apps/extension/src/features/siteData/siteDataWriteHook';

const realProfiles = (): ProfileVector[] => fx.profiles.filter(row => !row.synthetic);

function headFor(siteId: string, facts: Array<{ name: string; value: string }>) {
  return {
    key: 'k', schemaVersion: 1, revision: 3, observedAt: 1700000000000, signature: 's',
    ref: { siteId, kind: 'movie', externalId: 'ABC-123' },
    sourceUrl: `https://${siteId}.example/ABC-123`, localeHint: 'und',
    fields: { code: { value: 'ABC-123', coverage: 'complete' } },
    identity: { scheme: 'av-catalog', code: 'ABC-123', facts },
  };
}

async function emittedEvidence(siteId: string, facts: Array<{ name: string; value: string }>) {
  capture.ops = [];
  capture.context = {
    endpoint: 'https://cloud.test', capabilities: ['identity-proof-facts/1'],
    streamId: '0123456789abcdef0123456789abcdef', updatedAt: 1,
  };
  await noteSourceHeadCaptured(headFor(siteId, facts) as never);
  expect(capture.ops, `${siteId} 的 code 观察没入队`).toHaveLength(1);
  // enqueueObserve 收的是扁平入参（candidate 由 siteDataMutation 内部组装），这里按那一层读。
  return capture.ops[0] as unknown as {
    sourceSlot: JcsValue[];
    evidence: { kind: string; profile: string; identityFacts?: [string, string][] };
    proofFingerprint?: string;
    value?: JcsValue;
  };
}

beforeEach(() => { capture.ops = []; capture.context = null; });

describe('profile 名字面向量：evidence.profile 恒等于 siteId 且与注册表逐字一致（口径 1）', () => {
  it.each(realProfiles())('$siteId → profile=$profile', (p) => {
    expect(siteDataProfileName(p.siteId!), p.profile).toBe(p.siteId);
    expect(siteDataProfileName(p.siteId!), 'profile 名必须逐字等于 siteId（加后缀就断这条耦合）').toBe(p.profile);
  });

  it('真写钩子出站的 evidence.profile 就是 siteId，且落在向量登记的 profile 集合内', async () => {
    const names = new Set(fx.profiles.map(row => row.profile));
    for (const p of realProfiles()) {
      const candidate = await emittedEvidence(p.siteId!, []);
      expect(candidate.evidence.profile, `${p.siteId} 出站 profile 错位`).toBe(p.siteId);
      expect(candidate.sourceSlot[2], 'sourceSlot 里的 siteRef 也必须用同一站点').toEqual(['site', 1, p.siteId, 'movie', 'ABC-123']);
      expect(names.has(candidate.evidence.profile), `出站 profile ${candidate.evidence.profile} 不在注册集合里`).toBe(true);
      expect(candidate.evidence.kind, 'evidence.kind 必须是向量登记的取证位置').toBe(p.evidenceKind);
    }
  });

  it('向量里的 profile 集合非空、含全部已登记站点，且 noneValue 已登记', () => {
    expect(fx.profiles.length).toBeGreaterThanOrEqual(fx.coverage.minProfiles);
    expect(fx.coverage.profiles.slice().sort()).toEqual(fx.profiles.map(r => r.profile).slice().sort());
    expect(fx.noneValue).toBe(SITE_DATA_PROFILE_NONE_VALUE);
    expect(fx.profileNameRule).toContain('siteId');
  });
});

describe('factId 集合：出站 factId 必须在该 profile 的注册集合内（否则生产里才发现拒绝）', () => {
  it.each(realProfiles())('$siteId 的注册 factId === $factId', (p) => {
    expect(siteDataProfileFactId(p.siteId!)).toBe(p.factId);
    expect(Object.keys(SITE_DATA_PROFILE_FACTS).sort())
      .toEqual(fx.profiles.filter(r => !r.synthetic).map(r => r.siteId).sort());
  });

  it('采得到发实测值，采不到发 none，两种情况的 factId 都在注册集合内', async () => {
    for (const p of realProfiles()) {
      const registered = new Set([p.factId]);
      for (const fact of [undefined, ...p.collectedValues.map(value => [{ name: p.factId, value }])]) {
        const candidate = await emittedEvidence(p.siteId!, fact ?? []);
        const facts = candidate.evidence.identityFacts ?? [];
        expect(facts.length, `${p.siteId} 出站事实必须恰好 1 项`).toBe(1);
        expect(registered.has(facts[0]![0]), `出站 factId ${facts[0]![0]} 不在 ${p.profile} 的注册集合内`).toBe(true);
      }
    }
  });

  it('未登记站点不发明 factId（发不出事实就只能空数组，而那种 profile 云端也没注册）', () => {
    expect(siteDataProfileFactId('stripchat')).toBeUndefined();
    expect(siteDataIdentityFacts('stripchat', [{ name: 'x.y', value: 'z' }])).toEqual([]);
    expect(siteDataProfileFactId('example'), '不在注册集合里的站点，出站事实必须为空数组').toBeUndefined();
  });
});

describe('identityFacts 永不为空数组（口径 2：没有后缀要显式发 none）', () => {
  it.each(realProfiles())('$siteId 正常路径出站 identityFacts 不为空数组', async (p) => {
    const readFailure = await emittedEvidence(p.siteId!, []);
    const facts = readFailure.evidence.identityFacts ?? [];
    expect(facts, '读不到时必须发显式 none，不许发空数组').not.toEqual([]);
    expect(facts).toEqual([[p.factId, SITE_DATA_PROFILE_NONE_VALUE]]);
    expect(facts[0]![1]).toBe(fx.noneValue);
  });

  it.each(realProfiles())('$siteId 采到实测值时原样发出，不改写成 none', async (p) => {
    for (const value of p.collectedValues) {
      const candidate = await emittedEvidence(p.siteId!, [{ name: p.factId, value }]);
      expect(candidate.evidence.identityFacts ?? []).toEqual([[p.factId, value]]);
      expect(candidate.proofFingerprint, 'proofFingerprint 必须覆盖发出去的那份事实').toBeTruthy();
    }
  });

  it('proofFingerprint 与 identityFacts 同源：不同取值必须给出不同指纹', async () => {
    const p = realProfiles().find(row => row.collectedValues.length >= 2)!;
    expect(p, '需要至少一站有两个实测取值才能钉这条').toBeTruthy();
    const a = await emittedEvidence(p.siteId!, [{ name: p.factId, value: p.collectedValues[0]! }]);
    const b = await emittedEvidence(p.siteId!, [{ name: p.factId, value: p.collectedValues[1]! }]);
    expect(a.proofFingerprint).not.toBe(b.proofFingerprint);
    const none = await emittedEvidence(p.siteId!, []);
    expect(none.proofFingerprint, 'none 与任一实测值的指纹都必须不同（否则 none 只是换个写法）').not.toBe(a.proofFingerprint);
  });
});

describe('profile 向量自身的口径闸', () => {
  const allValues = () => fx.profiles.flatMap(row => row.values);

  it('每条取值都要带 file:line 证据，条数不少于登记值（防向量退化成记录本）', () => {
    const total = allValues().reduce((sum, v) => sum + v.evidence.length, 0)
      + fx.unregistered.reduce((sum, u) => sum + u.evidence.length, 0);
    expect(total, '证据串总数').toBeGreaterThanOrEqual(fx.coverage.minEvidenceStrings);
    for (const v of allValues()) {
      expect(v.evidence.length, `${v.value} 没有证据串`).toBeGreaterThan(0);
      expect(v.evidence.some(e => /\.(ts|go|md|json):\d+/.test(e) || /:\d+/.test(e)), `${v.value} 证据没带行号`).toBe(true);
    }
  });

  it('读不到态永不投版本票；未批版本证明的实测取值同样不投票但必须留在向量里', () => {
    for (const v of allValues().filter(row => row.origin === 'read-failure' || row.origin === 'no-producer')) {
      expect(v.value, '读不到必须编成 none').toBe(fx.noneValue);
      expect(v.editionClass, `${v.value} 不许投版本票`).toBe('');
    }
    // 未批（collected-unvoted）= 事实照发、版本类留空：这条把「不注册版本证明」显式记下来。
    const unvoted = allValues().filter(row => row.origin === 'collected-unvoted');
    expect(unvoted.length, '今天应有至少一条"实测但版本证明未批"的取值').toBeGreaterThan(0);
    for (const v of unvoted) {
      expect(v.editionClass, `${v.value} 未批却登记了版本类`).toBe('');
      expect(v.value, '未批取值必须是采集层实测值').not.toBe(fx.noneValue);
    }
  });

  it('证据不足的行列在 unregistered 里，且不许同时出现在 profiles 的取值集合里', () => {
    expect(fx.unregistered.length, '一条未定行都没有 ⇒ 这份向量没留证据不足的痕迹').toBeGreaterThan(0);
    const registered = new Set(allValues().map(v => v.value));
    for (const u of fx.unregistered) {
      expect(u.decision, u.item).not.toBe('');
      expect(u.evidence.length, `${u.item} 未定行没有证据`).toBeGreaterThan(0);
    }
    // -jp / -C 这类后缀今天没有任何生产者，必须留在未定行里。
    expect(fx.unregistered.some(u => /-jp|-C/.test(u.item)), '未定行里没登记番号后缀这一类').toBe(true);
    expect(registered.has('jp'), '-jp 不许被发明成注册取值').toBe(false);
    expect(registered.has('C'), '-C 不许被发明成注册取值').toBe(false);
  });

  it('覆盖闸：coverage.categories 每一类都要被某条向量引用到', () => {
    const seen = new Set(allValues().flatMap(v => v.categories).concat(fx.unregistered.flatMap(u => u.categories ?? [])));
    for (const cat of fx.coverage.categories) {
      expect(seen.has(cat), `类别 ${cat} 没有任何向量引用 ⇒ 覆盖缺失`).toBe(true);
    }
  });

  it('唯一来源闸：本文件与写钩子都不把 profile/factId 清单抄成第二份表', () => {
    const profilesSource = readFileSync(resolve(__dirname, '..', '..', 'apps/extension/src/features/siteData/siteDataProfiles.ts'), 'utf8');
    const hookSource = readFileSync(resolve(__dirname, '..', '..', 'apps/extension/src/features/siteData/siteDataWriteHook.ts'), 'utf8');
    // 表只许在 siteDataProfiles.ts 一处；写钩子必须改成调它，而不是自己再写一份映射。
    expect(hookSource, '写钩子重新内联了 profile 名').not.toMatch(/profile:\s*head\.ref\.siteId/);
    expect(hookSource).toMatch(/siteDataProfileName|siteDataIdentityFacts/);
    expect(profilesSource, 'profile 表被删空 ⇒ 向量成了唯一来源却没人读').toMatch(/SITE_DATA_PROFILE_FACTS/);
    for (const p of realProfiles()) {
      expect(profilesSource.includes(`'${p.factId}'`) || profilesSource.includes(`"${p.factId}"`),
        `factId ${p.factId} 在出站表里找不到 ⇒ 两端各写一份`).toBe(true);
    }
  });
});
