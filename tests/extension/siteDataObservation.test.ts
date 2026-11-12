/**
 * @file siteDataObservation.test.ts
 * @description 3.0 新域观察链本地态：observationId/signature 规范计算、seq 连续、head 投影、队尾去重、参与模式（母本§4.1/§4.3/§4.5，4a §1.2.2/§1.2.3/§1.2.4）
 */
import { describe, expect, it } from 'vitest';
import { jcsCanonicalBytes, sha256Hex } from '@javdb/sync-protocol';
import {
  appendLocalObservation,
  newObservationSlotState,
  readLocalHeadProjection,
  siteDataObservationId,
  siteDataObservationSignature,
  updateLocalParticipation,
  validateObservationSlotState,
  type SiteDataObservationSlotState,
} from '../../apps/extension/src/shared/protocols/siteDataObservation';
import { SiteDataPartitionError } from '../../apps/extension/src/shared/protocols/siteDataPartition';

const siteRef: (string | number)[] = ['site', 1, 'javbus', 'movie', 'ABC-001'];
const sourceSlot: (string | number)[] = ['field', 1, siteRef, 'favorite', 'zh-Hans'];
const streamId = 'a'.repeat(32);
const fp1 = 'b'.repeat(64);
const fp2 = 'c'.repeat(64);
const proof = 'd'.repeat(64);

function fresh(): SiteDataObservationSlotState {
  return newObservationSlotState(streamId, sourceSlot);
}

describe('observationId / observationSignature 规范计算', () => {
  it('observationId = SHA256(JCS(["observation-id",1,streamId,sourceSlot,sampleSeq])) 小写 hex', () => {
    const expected = sha256Hex(jcsCanonicalBytes(['observation-id', 1, streamId, sourceSlot, 1] as (string | number | (string | number)[])[]));
    expect(siteDataObservationId(streamId, sourceSlot, 1)).toBe(expected);
    expect(siteDataObservationId(streamId, sourceSlot, 1)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('seq 变化改变 id；streamId/slot 变化也改变 id', () => {
    const id1 = siteDataObservationId(streamId, sourceSlot, 1);
    expect(siteDataObservationId(streamId, sourceSlot, 2)).not.toBe(id1);
    expect(siteDataObservationId(streamId + '0', sourceSlot, 1)).not.toBe(id1);
    const otherSlot: (string | number)[] = ['field', 1, siteRef, 'title', 'zh-Hans'];
    expect(siteDataObservationId(streamId, otherSlot, 1)).not.toBe(id1);
  });
  it('sampleSeq 非法拒绝', () => {
    expect(() => siteDataObservationId(streamId, sourceSlot, 0)).toThrow('sample-seq');
    expect(() => siteDataObservationId(streamId, sourceSlot, 1.5)).toThrow('sample-seq');
    expect(() => siteDataObservationId('', sourceSlot, 1)).toThrow('stream-id');
  });
  it('signature = SHA256(JCS([CandidateKey数组, proofFingerprint|null]))；proof 参与身份', () => {
    const expected = sha256Hex(jcsCanonicalBytes([
      ['candidate', 1, sourceSlot, 'complete', fp1],
      proof,
    ] as (string | (string | number)[])[]));
    expect(siteDataObservationSignature(sourceSlot, 'complete', fp1, proof)).toBe(expected);
    expect(siteDataObservationSignature(sourceSlot, 'complete', fp1, null)).not.toBe(expected);
    expect(siteDataObservationSignature(sourceSlot, 'partial', fp1, null)).not.toBe(siteDataObservationSignature(sourceSlot, 'complete', fp1, null));
  });
});

describe('本地观察追加（单写者状态机）', () => {
  it('首条 seq=1、previous=null、participationRevision=0，complete 建立 lastComplete', () => {
    const state = fresh();
    const result = appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 });
    expect(result).toMatchObject({ status: 'appended', sampleSeq: 1, previousObservationId: null, participationRevision: 0 });
    expect(result.status === 'appended' && result.head).toEqual({
      latestObservationId: siteDataObservationId(streamId, sourceSlot, 1),
      lastCompleteObservationId: siteDataObservationId(streamId, sourceSlot, 1),
      sampleSeq: 1,
    });
  });
  it('partial 推进 latest 不覆盖 lastComplete（母本§4.3）', () => {
    const state = fresh();
    appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 });
    const partial = appendLocalObservation(state, { coverage: 'partial', valueFingerprint: fp2 });
    expect(partial.status === 'appended' && partial.head).toEqual({
      latestObservationId: siteDataObservationId(streamId, sourceSlot, 2),
      lastCompleteObservationId: siteDataObservationId(streamId, sourceSlot, 1),
      sampleSeq: 2,
    });
    const nextComplete = appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 });
    if (nextComplete.status !== 'appended') throw new Error('expected appended');
    expect(nextComplete.head.lastCompleteObservationId).toBe(siteDataObservationId(streamId, sourceSlot, 3));
  });
  it('连续同 signature → noop 不分配 seq；A→B→A 序列保留（母本§4.1.1/§4.4）', () => {
    const state = fresh();
    const first = appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 });
    const firstId = first.status === 'appended' ? first.observationId : '';
    const dup = appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 });
    expect(dup).toEqual({ status: 'noop', reason: 'duplicate-signature', observationId: firstId });
    expect(state.nextSampleSeq).toBe(2);
    const b = appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp2 });
    expect(b.status === 'appended' && b.sampleSeq).toBe(2);
    // A→B→A：新 A 与队尾 B 不同签名 → 成为 B 之后的新事件，不丢弃。
    const aAgain = appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 });
    expect(aAgain.status === 'appended' && aAgain.sampleSeq).toBe(3);
    expect(aAgain.status === 'appended' && aAgain.previousObservationId).toBe(b.status === 'appended' ? b.observationId : '');
  });
  it('proof 更新产生新事件（同候选+有效新证明=下一 seq，母本§4.1.1）', () => {
    const state = fresh();
    const base = appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 });
    const withProof = appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1, proofFingerprint: proof });
    if (withProof.status !== 'appended') throw new Error('expected appended');
    expect(withProof.sampleSeq).toBe(2);
    expect(withProof.previousObservationId).toBe(base.status === 'appended' ? base.observationId : '');
  });
  it('retired 槽拒绝新 observe（409 site-data-stream-retired 的本地前置）', () => {
    const state = fresh();
    updateLocalParticipation(state, 'retired', 2);
    expect(() => appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 })).toThrow('stream-retired');
  });
  it('head 投影读取与状态自洽校验', () => {
    const state = fresh();
    appendLocalObservation(state, { coverage: 'complete', valueFingerprint: fp1 });
    expect(readLocalHeadProjection(state)).toEqual({
      latestObservation: siteDataObservationId(streamId, sourceSlot, 1),
      lastCompleteObservation: siteDataObservationId(streamId, sourceSlot, 1),
      sampleSeq: 1,
      participationRevision: 0,
    });
    validateObservationSlotState(state);
    state.headSampleSeq = 2;
    expect(() => validateObservationSlotState(state)).toThrow('head-mismatch');
    state.headSampleSeq = 1;
    state.nextSampleSeq = 3;
    expect(() => validateObservationSlotState(state)).toThrow('sample-seq');
  });
});

describe('参与模式（母本§4.5）', () => {
  it('mode/revision 不变 → 无更新；变化 → 记录', () => {
    const state = fresh();
    expect(updateLocalParticipation(state, 'active', 1)).toBe(true);
    expect(state.participation).toEqual({ mode: 'active', revision: 1 });
    expect(updateLocalParticipation(state, 'active', 1)).toBe(false);
    expect(updateLocalParticipation(state, 'retired', 2)).toBe(true);
    expect(state.participation).toEqual({ mode: 'retired', revision: 2 });
  });
  it('retired 后恢复 active 记录新 revision', () => {
    const state = fresh();
    updateLocalParticipation(state, 'active', 1);
    updateLocalParticipation(state, 'retired', 2);
    updateLocalParticipation(state, 'active', 3);
    expect(state.participation).toEqual({ mode: 'active', revision: 3 });
  });
});
