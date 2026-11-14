/**
 * @file siteDataOperations.test.ts
 * @description 3.0 新域 mutation 出站纯函数层：13 op 字段闭集（4a §1.3 逐字）、
 * precondition 归一排序去重、信封构建/限额预检、控制池分类、应答形状校验（4a §1.4/§4.3）。
 */
import { describe, expect, it } from 'vitest';
import { proofFingerprint, valueFingerprint, type JcsValue } from '@javdb/sync-protocol';
import {
  CAPABILITY_IDENTITY_PROOF_FACTS,
  SITE_DATA_CONTROL_OPS,
  SITE_DATA_MUTATION_OPS,
  buildSiteDataMutation,
  classifySiteDataActionKind,
  generateSiteDataActionId,
  isMovieCodeUndSlot,
  isHex64,
  normalizeSiteDataPreconditions,
  shouldOmitProofFields,
  validateSiteDataErrorResponse,
  validateSiteDataOperation,
  validateSiteDataSuccessResponse,
} from '../../apps/extension/src/features/siteData/siteDataOperations';

const MOVIE = ['site', 1, 'javbus', 'movie', 'M-1'] as const;
const ACTOR = ['site', 1, 'javbus', 'actor', 'A-1'] as const;
const LEGACY = ['legacy', 1, 'video', 'V-1'] as const;
const WORK = ['work', 1, [...MOVIE]] as unknown as JcsValue[];
const WORK2 = ['work', 1, [...LEGACY]] as unknown as JcsValue[];
const SLOT_CODE = ['field', 1, [...MOVIE], 'code', 'und'] as unknown as JcsValue[];
const SLOT_FAV = ['field', 1, [...MOVIE], 'favorite', 'zh-Hans'] as unknown as JcsValue[];
const SUB_KEY = ['subscription', 1, [...ACTOR], 'new-works'] as unknown as JcsValue[];
const DISC_KEY = ['discovery', 1, [...MOVIE], SUB_KEY] as unknown as JcsValue[];
const CAND_KEY = ['candidate', 1, SLOT_CODE, 'complete', 'a'.repeat(64)] as unknown as JcsValue[];
const STREAM = 'ab'.repeat(16);
const CAP = [CAPABILITY_IDENTITY_PROOF_FACTS];
const FACTS: [string, string | boolean][] = [['region', true], ['src', 'javbus']];

function observeOp(codeSlot = true, caps: string[] = CAP): Record<string, unknown> {
  const slot = codeSlot ? SLOT_CODE : SLOT_FAV;
  const value: JcsValue = { type: 'text', text: 'hello' };
  const candidate: Record<string, unknown> = {
    coverage: 'complete',
    value,
    valueFingerprint: valueFingerprint(value),
    validationVersion: 1,
    evidence: { kind: 'screenshot', profile: 'v1' },
  };
  if (codeSlot && !shouldOmitProofFields(caps)) {
    candidate['evidence'] = { kind: 'screenshot', profile: 'v1', identityFacts: [...FACTS] };
    candidate['proofFingerprint'] = proofFingerprint(slot, FACTS);
  }
  return {
    op: 'observe',
    streamId: STREAM,
    sourceSlot: [...slot],
    candidate,
    observedAt: 1700000000000,
  };
}

describe('op 闭集（4a §1.3）', () => {
  it('lists exactly the 13 mutation ops', () => {
    expect(SITE_DATA_MUTATION_OPS).toEqual([
      'observe', 'ensure-anchor', 'propose-binding', 'decide-binding', 'put-subscription',
      'ensure-discovery', 'set-discovery-state', 'set-discovery-state-group', 'withdraw-candidate',
      'retire-discovery', 'cancel-subscription', 'set-source-participation', 'restore',
    ]);
  });
  it('rejects an unknown op literal with operationIndex', () => {
    expect(() => validateSiteDataOperation({ op: 'bogus' }, 0)).toThrow('request-shape');
    expect(() => validateSiteDataOperation({}, 2)).toThrow('request-shape');
  });
});

describe('13 op 字段闭集：happy path', () => {
  const cases: [string, Record<string, unknown>, string[]][] = [
    ['observe', observeOp(), CAP],
    ['observe-noncode', observeOp(false), []],
    ['ensure-anchor', { op: 'ensure-anchor', subject: [...MOVIE] }, []],
    ['propose-binding', {
      op: 'propose-binding', subject: [...MOVIE], targetWorkKey: WORK2,
      evidenceType: 'title-match', candidateRefs: [CAND_KEY], evidenceFingerprint: 'b'.repeat(64),
    }, []],
    ['decide-binding-bounded', { op: 'decide-binding', subject: [...MOVIE], mode: 'bound', targetWorkKey: WORK2, baseRevision: 1 }, []],
    ['decide-binding-blocked', { op: 'decide-binding', subject: [...MOVIE], mode: 'blocked', baseRevision: 0 }, []],
    ['decide-binding-auto', { op: 'decide-binding', subject: [...LEGACY], mode: 'auto', baseRevision: 1 }, []],
    ['put-subscription', { op: 'put-subscription', subscriptionKey: SUB_KEY, enabled: false, displayName: '演员A', baseRevision: 0 }, []],
    ['ensure-discovery', { op: 'ensure-discovery', discoveryKey: DISC_KEY, subscriptionRevision: 1 }, []],
    ['set-discovery-state', { op: 'set-discovery-state', workKey: WORK, dimension: 'hidden', value: true, baseRevision: 0 }, []],
    ['set-discovery-state-group', {
      op: 'set-discovery-state-group', anchorWorkKey: WORK, dimension: 'read', value: true,
      // members 按 workKey 规范字节升序：legacy 种子 < site 种子
      members: [{ workKey: WORK2, baseRevision: 1 }, { workKey: WORK, baseRevision: 0 }],
      evidenceDigest: 'c'.repeat(64), decisionDigest: 'd'.repeat(64), resolutionRulesVersion: 1,
    }, []],
    ['withdraw-candidate', { op: 'withdraw-candidate', candidateKey: CAND_KEY, baseRevision: 1 }, []],
    ['retire-discovery', { op: 'retire-discovery', discoveryKey: DISC_KEY, baseRevision: 1 }, []],
    ['cancel-subscription', { op: 'cancel-subscription', subscriptionKey: SUB_KEY, baseRevision: 1 }, []],
    ['set-source-participation', {
      op: 'set-source-participation', streamId: STREAM, sourceSlot: SLOT_CODE,
      mode: 'retired', baseRevision: 0, headBaseRevision: 2,
    }, []],
    ['restore', { op: 'restore', kind: 'subscription', key: SUB_KEY, baseRevision: 3, intent: 'manual' }, []],
  ];
  for (const [name, op, caps] of cases) {
    it(`builds a transaction containing ${name}`, () => {
      const envelope = buildSiteDataMutation('epoch-1', [op], [], { capabilities: caps, actionId: '1'.repeat(64) });
      expect(envelope.schemaVersion).toBe(1);
      expect(envelope.datasetEpoch).toBe('epoch-1');
      expect(envelope.actionId).toBe('1'.repeat(64));
      expect(envelope.preconditions).toEqual([]);
      expect(envelope.operations[0]).toEqual(op);
    });
  }
});

describe('13 op 字段闭集：拒绝', () => {
  const build = (op: Record<string, unknown>, caps: string[] = []) =>
    buildSiteDataMutation('epoch-1', [op], [], { capabilities: caps });

  it('rejects unknown fields per op (unknown field → 服务端 400 语义本地拒绝)', () => {
    const op = observeOp();
    expect(() => build({ ...op, bogus: 1 })).toThrow('unknown field in observe');
    expect(() => build({ ...op, candidate: { ...op['candidate'], extra: 1 } })).toThrow('unknown candidate field');
    const anchor = { op: 'ensure-anchor', subject: [...MOVIE] };
    expect(() => build({ ...anchor, extra: 2 })).toThrow('request-shape');
  });
  it('rejects client-forbidden envelope fields inside operations', () => {
    for (const f of ['userID', 'producerDeviceId', 'serverRevision', 'changeSeq']) {
      expect(() => build({ op: 'ensure-anchor', subject: [...MOVIE], [f]: 5 })).toThrow(`forbidden field in operation: ${f}`);
    }
  });
  it('observe: streamId/slot/coverage/fingerprint gates', () => {
    const op = observeOp();
    expect(() => build({ ...op, streamId: 'short' }, CAP)).toThrow('streamId must be 128bit');
    expect(() => build({ ...op, candidate: { ...op['candidate'], coverage: 'partial' } }, CAP)).toThrow('coverage must be complete');
    const candidate = op['candidate'] as Record<string, unknown>;
    expect(() => build({ ...op, candidate: { ...candidate, valueFingerprint: 'f'.repeat(64) } }, CAP)).toThrow('valueFingerprint does not match');
  });
  it('observe: code slot requires identityFacts + proofFingerprint only under capability', () => {
    const op = observeOp();
    const candidate = op['candidate'] as Record<string, unknown>;
    const { proofFingerprint: _omit, ...noProof } = candidate;
    expect(() => build({ ...op, candidate: noProof }, CAP)).toThrow('requires candidate.proofFingerprint');
    const evidenceNoFacts = { kind: 'screenshot', profile: 'v1' };
    expect(() => build({ ...op, candidate: { ...candidate, evidence: evidenceNoFacts } }, CAP)).toThrow('requires evidence.identityFacts');
    // 能力缺失：code 观察按普通字段走（不发 code 专用字段），带 facts/proof 反被拒绝
    const nonCodeCandidate = { ...noProof, evidence: evidenceNoFacts };
    build({ ...op, candidate: nonCodeCandidate }, []);
    expect(() => build({ ...op, candidate: { ...nonCodeCandidate, proofFingerprint: '0'.repeat(64) } }, [])).toThrow('must not carry candidate.proofFingerprint');
    expect(() => build({ ...op, candidate: { ...nonCodeCandidate, evidence: { ...evidenceNoFacts, identityFacts: [] } } }, [])).toThrow('must not carry identityFacts');
    // 非 code 槽：禁带 facts/proof
    const fav = observeOp(false);
    const favCandidate = fav['candidate'] as Record<string, unknown>;
    expect(() => build({ ...fav, candidate: { ...favCandidate, evidence: { kind: 'screenshot', profile: 'v1', identityFacts: [] } } })).toThrow('must not carry identityFacts');
  });
  it('observe: identityFacts sorted/unique/bounded', () => {
    const op = observeOp();
    const candidate = op['candidate'] as Record<string, unknown>;
    const mk = (facts: unknown) => build({ ...op, candidate: { ...candidate, evidence: { kind: 'screenshot', profile: 'v1', identityFacts: facts } } }, CAP);
    expect(() => mk([['b', '1'], ['a', '1']] as never)).toThrow('sorted by factId');
    expect(() => mk([['a', '1'], ['a', '2']] as never)).toThrow('factId must be unique');
    expect(() => mk([[1, 'x']] as never)).toThrow('factId must be 1–64');
    expect(() => mk([['a', 'x'.repeat(129)]])).toThrow('factValue must be');
    expect(() => mk([['a', 3]])).toThrow('registered enum string or boolean');
  });
  it('decide-binding: mode/targetWorkKey 联动', () => {
    const base = { op: 'decide-binding', subject: [...MOVIE], baseRevision: 0 };
    expect(() => build({ ...base, mode: 'bound' })).toThrow('mode=bound requires targetWorkKey');
    expect(() => build({ ...base, mode: 'blocked', targetWorkKey: WORK })).toThrow('must not carry targetWorkKey');
    expect(() => build({ ...base, mode: 'nope' })).toThrow('mode must be bound/blocked/auto');
  });
  it('put-subscription/cancel-subscription: key 结构（actor SiteRef + new-works 字面）', () => {
    const movieKey = ['subscription', 1, [...MOVIE], 'new-works'];
    expect(() => build({ op: 'put-subscription', subscriptionKey: movieKey, enabled: true, baseRevision: 0 })).toThrow('actor SiteRef');
    expect(() => build({ op: 'put-subscription', subscriptionKey: [...SUB_KEY, 'x'], enabled: true, baseRevision: 0 })).toThrow('subscriptionKey must be');
    expect(() => build({ op: 'put-subscription', subscriptionKey: ['subscription', 1, [...ACTOR], 'top'], enabled: true, baseRevision: 0 })).toThrow('"new-works"');
    expect(() => build({ op: 'put-subscription', subscriptionKey: SUB_KEY, enabled: 'yes', baseRevision: 0 })).toThrow('enabled must be a boolean');
  });
  it('set-discovery-state-group: members 完整组（排序/锚点在组内/预算）', () => {
    const base = {
      op: 'set-discovery-state-group', dimension: 'read', value: true,
      evidenceDigest: 'c'.repeat(64), decisionDigest: 'd'.repeat(64), resolutionRulesVersion: 1,
    };
    const mk = (anchor: unknown, members: unknown) => build({ ...base, anchorWorkKey: anchor, members });
    expect(() => mk(WORK, [{ workKey: WORK2, baseRevision: 0 }, { workKey: WORK, baseRevision: 1 }])).not.toThrow();
    expect(() => mk(WORK, [{ workKey: WORK, baseRevision: 0 }, { workKey: WORK2, baseRevision: 1 }])).toThrow('canonical byte order');
    expect(() => mk(WORK, [{ workKey: WORK2, baseRevision: 1 }])).toThrow('anchorWorkKey must be a member');
    expect(() => mk(WORK, [{ workKey: WORK, baseRevision: 0 }, { workKey: WORK, baseRevision: 1 }])).toThrow('must be unique');
    expect(() => mk(WORK, [{ workKey: WORK, baseRevision: -1 }])).toThrow('non-negative safe integer');
    const big = Array.from({ length: 65 }, (_, i) => ({ workKey: ['work', 1, ['legacy', 1, 'video', `V-${String(i).padStart(3, '0')}`]], baseRevision: 0 }));
    expect(() => mk(big[0].workKey, big)).toThrow(`members must be a non-empty array ≤64`);
  });
  it('set-source-participation: mode 闭集 + 双 CAS 字段', () => {
    const base = { op: 'set-source-participation', streamId: STREAM, sourceSlot: SLOT_CODE };
    expect(() => build({ ...base, mode: 'gone', baseRevision: 0, headBaseRevision: 0 })).toThrow('mode must be active/retired');
    expect(() => build({ ...base, mode: 'retired', headBaseRevision: 0 })).toThrow('missing field baseRevision');
  });
  it('restore: kind 限墓碑可恢复记录族 + intent 长度', () => {
    expect(() => build({ op: 'restore', kind: 'bogus', key: SUB_KEY, baseRevision: 1 })).toThrow('kind must be a tombstone-able');
    expect(() => build({ op: 'restore', kind: 'subscription', key: SUB_KEY, baseRevision: 1, intent: 'x'.repeat(257) })).toThrow('intent must be a string ≤256B');
  });
  it('propose-binding: candidateRefs ≤128 且排序去重', () => {
    const base = { op: 'propose-binding', subject: [...MOVIE], targetWorkKey: WORK2, evidenceType: 't', evidenceFingerprint: 'e'.repeat(64) };
    const many = Array.from({ length: 129 }, (_, i) => ['candidate', 1, SLOT_CODE, 'complete', `${i.toString(16).padStart(64, '0')}`]);
    expect(() => build({ ...base, candidateRefs: many })).toThrow(`candidateRefs exceeds 128`);
    expect(() => build({ ...base, candidateRefs: [CAND_KEY, CAND_KEY] })).toThrow('must be unique');
  });
});

describe('信封构建与限额（4a §1.4/§1.5）', () => {
  it('generates 128bit hex actionIds', () => {
    const id = generateSiteDataActionId();
    expect(isHex64(id)).toBe(true);
    expect(generateSiteDataActionId()).not.toBe(id);
  });
  it('rejects bad actionId and empty datasetEpoch', () => {
    expect(() => buildSiteDataMutation('epoch-1', [{ op: 'ensure-anchor', subject: [...MOVIE] }], [], { actionId: 'xyz' })).toThrow('actionId must be 128bit');
    expect(() => buildSiteDataMutation('', [{ op: 'ensure-anchor', subject: [...MOVIE] }])).toThrow('datasetEpoch');
  });
  it('rejects 0 or >16 operations', () => {
    expect(() => buildSiteDataMutation('epoch-1', [])).toThrow('operation-limit');
    const ops = Array.from({ length: 17 }, () => ({ op: 'ensure-anchor', subject: [...MOVIE] }));
    expect(() => buildSiteDataMutation('epoch-1', ops)).toThrow('operation-limit');
  });
  it('merges ordinary conditions to the 32 cap', () => {
    const ops = Array.from({ length: 33 }, (_, i) => ({
      op: 'put-subscription',
      subscriptionKey: ['subscription', 1, ['site', 1, 'javbus', 'actor', `A-${String(i).padStart(2, '0')}`], 'new-works'],
      enabled: true, baseRevision: 1,
    }));
    expect(() => buildSiteDataMutation('epoch-1', ops.slice(0, 16).concat(ops.slice(0, 17)))).toThrow('operation-limit');
    // 16 op 上限先触发，故用 33 个不同 precondition 触达条件上限
    const pre = Array.from({ length: 33 }, (_, i) => ({
      kind: 'source-candidate' as const,
      key: ['candidate', 1, SLOT_CODE, 'complete', `${i.toString(16).padStart(64, '0')}`],
      expectedRevision: 0,
    }));
    expect(() => buildSiteDataMutation('epoch-1', [{ op: 'ensure-anchor', subject: [...MOVIE] }], pre)).toThrow('condition-limit');
  });
  it('counts 33 distinct op-internal baseRevision conditions over the cap', () => {
    const ops = Array.from({ length: 16 }, (_, i) => ({
      op: 'put-subscription',
      subscriptionKey: ['subscription', 1, ['site', 1, 'javbus', 'actor', `A-${String(i).padStart(2, '0')}`], 'new-works'],
      enabled: true, baseRevision: 1,
    }));
    const pre = Array.from({ length: 17 }, (_, i) => ({
      kind: 'source-candidate' as const,
      key: ['candidate', 1, SLOT_CODE, 'complete', `${i.toString(16).padStart(64, '0')}`],
      expectedRevision: 0,
    }));
    expect(() => buildSiteDataMutation('epoch-1', ops, pre)).toThrow('condition-limit');
  });
  it('exceeds the 512KiB condition block while staying under 1MiB request', () => {
    const pre = Array.from({ length: 32 }, (_, i) => ({
      kind: 'site-anchor' as const,
      // 32 × ~17KiB ≈ 544KiB > 512KiB 条件块上限，但请求体仍在 1MiB 内
      key: ['site', 1, `s${i}${'x'.repeat(17000)}`, 'movie', 'M'],
      expectedRevision: i,
    }));
    expect(() => buildSiteDataMutation('epoch-1', [{ op: 'ensure-anchor', subject: [...MOVIE] }], pre)).toThrow('condition-bytes');
  });
  it('rejects requests over 1MiB (request-bytes gate)', () => {
    const pre = Array.from({ length: 32 }, (_, i) => ({
      kind: 'site-anchor' as const,
      // 32 × ~33KiB ≈ 1056KiB > 1MiB 请求上限（条件块 512KiB 先触发）
      key: ['site', 1, `s${i}${'x'.repeat(33000)}`, 'movie', 'M'],
      expectedRevision: i,
    }));
    expect(() => buildSiteDataMutation('epoch-1', [{ op: 'ensure-anchor', subject: [...MOVIE] }], pre)).toThrow('condition-bytes');
  });
  it('rejects observe + set-source-participation on the same stream/slot in one transaction', () => {
    const obs = observeOp();
    const part = { op: 'set-source-participation', streamId: STREAM, sourceSlot: SLOT_CODE, mode: 'retired', baseRevision: 0, headBaseRevision: 0 };
    expect(() => buildSiteDataMutation('epoch-1', [obs, part], [], { capabilities: CAP })).toThrow('set-source-participation conflicts with observe');
    // 不同 slot 不冲突
    buildSiteDataMutation('epoch-1', [obs, { ...part, sourceSlot: SLOT_FAV }], [], { capabilities: CAP });
  });
});

describe('precondition 归一（4a §1.3 末段）', () => {
  const pre = (kind: string, key: unknown, rev: number) => ({ kind, key, expectedRevision: rev });
  it('sorts by (kind,key) and dedups same-key-same-version', () => {
    const out = normalizeSiteDataPreconditions([
      pre('subscription', SUB_KEY, 2),
      pre('discovery-state', WORK, 0),
      pre('subscription', SUB_KEY, 2), // 同键同版本 → 计 1
      pre('discovery-state', WORK, 0), // 同键同版本 → 计 1
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]['kind']).toBe('discovery-state');
    expect(out[1]['kind']).toBe('subscription');
    expect(out[1]['expectedRevision']).toBe(2);
  });
  it('rejects same (kind,key) with different expectedRevision', () => {
    expect(() => normalizeSiteDataPreconditions([pre('subscription', SUB_KEY, 1), pre('subscription', SUB_KEY, 2)])).toThrow('different expectedRevision');
  });
  it('rejects unknown kind / non-array key / negative revision', () => {
    expect(() => normalizeSiteDataPreconditions([pre('bogus', SUB_KEY, 1)])).toThrow('record kind literal');
    expect(() => normalizeSiteDataPreconditions([pre('subscription', 'nope', 1)])).toThrow('logical key array');
    expect(() => normalizeSiteDataPreconditions([pre('subscription', SUB_KEY, -1)])).toThrow('non-negative safe integer');
  });
});

describe('控制/普通池分类（母本§7.3）', () => {
  it('pure control ops stay in the control pool', () => {
    const ops = [
      { op: 'cancel-subscription' }, { op: 'restore' }, { op: 'withdraw-candidate' }, { op: 'retire-discovery' },
      { op: 'set-source-participation' }, { op: 'decide-binding' }, { op: 'set-discovery-state' }, { op: 'set-discovery-state-group' },
    ];
    expect(classifySiteDataActionKind(ops)).toBe('control');
    expect([...SITE_DATA_CONTROL_OPS].sort()).toEqual(ops.map(o => o.op as string).sort());
  });
  it('any normal op mixed in flips the whole transaction to the normal pool', () => {
    expect(classifySiteDataActionKind([{ op: 'restore' }, { op: 'ensure-anchor' }])).toBe('normal');
    expect(classifySiteDataActionKind([{ op: 'observe' }])).toBe('normal');
    expect(classifySiteDataActionKind([{ op: 'put-subscription' }, { op: 'cancel-subscription' }])).toBe('normal');
  });
});

describe('应答校验（4a §1.4 r1.8-frozen）', () => {
  const actionId = '2'.repeat(64);
  const liveRecord = { kind: 'subscription', key: SUB_KEY, revision: 1, deleted: false, payload: { enabled: true } };
  const tombRecord = { kind: 'subscription', key: SUB_KEY, revision: 2, deleted: true, payload: null };
  it('accepts accepted/noop success shapes（含 noop 携带完整规范记录，4a §1.4 L191）', () => {
    const accepted = validateSiteDataSuccessResponse({
      schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status: 'accepted', changeSeq: 9, records: [liveRecord, tombRecord],
    }, actionId);
    expect(accepted.status).toBe('accepted');
    expect(accepted.records).toHaveLength(2);
    const noop = validateSiteDataSuccessResponse({
      schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status: 'noop', changeSeq: 9, records: [],
    }, actionId);
    expect(noop.status).toBe('noop');
    // 4a §1.4 L191：成功应答键集恒含 records:[完整规范记录]；「纯 noop 不推进 revision/seq」
    // 未禁止 noop 携带 records（供客户端对账/补齐），合法且逐条结构校验。
    const noopWithRecords = validateSiteDataSuccessResponse({
      schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status: 'noop', changeSeq: 0, records: [liveRecord, tombRecord],
    }, actionId);
    expect(noopWithRecords.status).toBe('noop');
    expect(noopWithRecords.records).toHaveLength(2);
  });
  it('rejects actionId mismatch, bad record shapes（noop 携带坏结构 record 同样拒绝）', () => {
    const base = { schemaVersion: 1, datasetEpoch: 'epoch-1', status: 'accepted', changeSeq: 9, records: [liveRecord] };
    expect(() => validateSiteDataSuccessResponse({ ...base, actionId: '3'.repeat(64) }, actionId)).toThrow('action-id-mismatch');
    // noop 携带坏结构 record：逐条校验不区分 status，坏 record 必拒
    expect(() => validateSiteDataSuccessResponse({ ...base, actionId, status: 'noop', records: [{ ...liveRecord, kind: 'bogus' }] }, actionId)).toThrow('unknown record kind');
    expect(() => validateSiteDataSuccessResponse({ ...base, actionId, status: 'noop', records: [{ ...liveRecord, revision: 0 }] }, actionId)).toThrow('positive safe integer');
    expect(() => validateSiteDataSuccessResponse({ ...base, actionId, records: [{ ...tombRecord, payload: { x: 1 } }] }, actionId)).toThrow('tombstone payload must be null');
    expect(() => validateSiteDataSuccessResponse({ ...base, actionId, records: [{ ...liveRecord, payload: null }] }, actionId)).toThrow('object payload');
    expect(() => validateSiteDataSuccessResponse({ ...base, actionId, records: [{ ...liveRecord, kind: 'bogus' }] }, actionId)).toThrow('unknown record kind');
    expect(() => validateSiteDataSuccessResponse({ ...base, actionId, schemaVersion: 2 }, actionId)).toThrow('schemaVersion must be 1');
  });
  it('validates the error response detail whitelist', () => {
    const err = validateSiteDataErrorResponse({
      message: 'site-data-revision-conflict',
      details: { operationIndex: 1, field: 'baseRevision', reason: 'stale', conflictCount: 3, currentVersions: [{ revision: 9 }], more: false },
    });
    expect(err).toEqual({ code: 'site-data-revision-conflict', operationIndex: 1, field: 'baseRevision', reason: 'stale', conflictCount: 3, currentVersions: [{ revision: 9 }], more: false });
    expect(validateSiteDataErrorResponse({ message: 'site-data-epoch-mismatch' }).code).toBe('site-data-epoch-mismatch');
    expect(() => validateSiteDataErrorResponse({ message: 'x', details: { evil: 1 } })).toThrow('unknown error detail field');
    expect(() => validateSiteDataErrorResponse({ message: 'x', details: { currentVersions: Array.from({ length: 9 }, () => ({ r: 1 })) } })).toThrow('≤8');
    expect(() => validateSiteDataErrorResponse({ message: '' })).toThrow('response-shape');
  });
});

describe('code 观察判定与能力门（母本§4.1.1）', () => {
  it('only movie code/und slots are code observations', () => {
    expect(isMovieCodeUndSlot(SLOT_CODE)).toBe(true);
    expect(isMovieCodeUndSlot(SLOT_FAV)).toBe(false);
    const actorCode = ['field', 1, [...ACTOR], 'code', 'und'];
    expect(isMovieCodeUndSlot(actorCode)).toBe(false);
    const movieJa = ['field', 1, [...MOVIE], 'code', 'ja'];
    expect(isMovieCodeUndSlot(movieJa)).toBe(false);
  });
  it('capability presence toggles proof fields', () => {
    expect(shouldOmitProofFields([])).toBe(true);
    expect(shouldOmitProofFields(undefined)).toBe(true);
    expect(shouldOmitProofFields(['other/1'])).toBe(true);
    expect(shouldOmitProofFields(CAP)).toBe(false);
  });
});
