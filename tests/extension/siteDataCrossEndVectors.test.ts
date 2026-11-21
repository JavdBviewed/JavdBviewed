/**
 * site-data 跨端键形态对照（P7b：接线不私改协议，用断言锁定扩展侧派生与
 * Cloud Go 侧 internal/sitedata/keys.go 逐字一致；期望串为 keys.go 字面转写，
 * 来源行号注释在各用例内。JCS 序列化本体向量见 siteDataJcs.test.ts（r1.2 J01–J07，Go 同源）。
 */
import { describe, expect, it } from 'vitest';
import {
  makeSiteDataLogicalKey,
  makeSiteDataObservationKey,
} from '../../apps/extension/src/shared/protocols/siteDataPartition';
import { valueFingerprint, proofFingerprint } from '@javdb/sync-protocol';

const STREAM = '0123456789abcdef0123456789abcdef';
const SITE_JAVDB = ['site', 1, 'javdb', 'movie', 'ABC-123'];
const ACTOR = ['site', 1, 'javdb', 'actor', 'act-9'];
const SLOT_TITLE: unknown[] = ['field', 1, SITE_JAVDB, 'title', 'und'];
const FP64 = 'a'.repeat(64);

describe('site-data 键形态跨端对照（Go keys.go 字面）', () => {
  it('site：["site",1,siteId,kind,externalId]（keys.go SiteRef）', () => {
    const key = makeSiteDataLogicalKey('site', ['javdb', 'movie', 'ABC-123']);
    expect(key.keyJson).toBe('["site",1,"javdb","movie","ABC-123"]');
  });

  it('field：["field",1,siteRef,field,locale]（keys.go SourceSlot :162-183）', () => {
    const key = makeSiteDataLogicalKey('field', [SITE_JAVDB, 'title', 'und']);
    expect(key.keyJson).toBe('["field",1,["site",1,"javdb","movie","ABC-123"],"title","und"]');
  });

  it('source-head：["source-head",1,streamId,sourceSlot]（keys.go SourceHeadKey）', () => {
    const key = makeSiteDataLogicalKey('source-head', [STREAM, SLOT_TITLE]);
    expect(JSON.parse(key.keyJson)).toEqual(['source-head', 1, STREAM, SLOT_TITLE]);
  });

  it('source-participation：版本=1，成员 [streamId, sourceSlot]（keys.go）', () => {
    const key = makeSiteDataLogicalKey('source-participation', [STREAM, SLOT_TITLE]);
    expect(JSON.parse(key.keyJson)).toEqual(['source-participation', 1, STREAM, SLOT_TITLE]);
  });

  it('candidate：["candidate",1,sourceSlot,coverage,valueFingerprint]，coverage 字面位 members[1]（keys.go :1290 处 CandidateKey 同形）', () => {
    const key = makeSiteDataLogicalKey('candidate', [SLOT_TITLE, 'complete', FP64]);
    expect(JSON.parse(key.keyJson)).toEqual(['candidate', 1, SLOT_TITLE, 'complete', FP64]);
  });

  it('subscription：版本=1，固定尾成员 "new-works"（keys.go SubscriptionKey）', () => {
    const key = makeSiteDataLogicalKey('subscription', [ACTOR, 'new-works']);
    expect(JSON.parse(key.keyJson)).toEqual(['subscription', 1, ACTOR, 'new-works']);
  });

  it('discovery：版本=1，成员 [movieSiteRef, subscriptionKey值]（keys.go DiscoveryKey）', () => {
    const sub = makeSiteDataLogicalKey('subscription', [ACTOR, 'new-works']);
    const key = makeSiteDataLogicalKey('discovery', [SITE_JAVDB, JSON.parse(sub.keyJson)]);
    expect(JSON.parse(key.keyJson)).toEqual(['discovery', 1, SITE_JAVDB, ['subscription', 1, ACTOR, 'new-works']]);
  });

  it('discovery-state：版本=1，dimension 仅 read|hidden（keys.go DiscoveryStateKey）', () => {
    const work = ['work', 1, SITE_JAVDB];
    const key = makeSiteDataLogicalKey('discovery-state', [work, 'read']);
    expect(JSON.parse(key.keyJson)).toEqual(['discovery-state', 1, work, 'read']);
    expect(() => makeSiteDataLogicalKey('discovery-state', [work, 'viewed'])).toThrow();
  });

  it('decision：版本=1，idx0 ∈ site|legacy（keys.go DecisionKey）', () => {
    const key = makeSiteDataLogicalKey('decision', ['site', SITE_JAVDB]);
    expect(JSON.parse(key.keyJson)).toEqual(['decision', 1, 'site', SITE_JAVDB]);
    expect(() => makeSiteDataLogicalKey('decision', ['actor', SITE_JAVDB])).toThrow();
  });

  it('legacy：["legacy",1,"video",id] 固定字面 "video"（keys.go LegacyRef）', () => {
    const key = makeSiteDataLogicalKey('legacy', ['video', 'r1234567']);
    expect(key.keyJson).toBe('["legacy",1,"video","r1234567"]');
  });

  it('observation 键：64hex 字符串，keyHex = "o:"+UTF8 hex（siteDataPartition observationIdKeyHex）', () => {
    const key = makeSiteDataObservationKey('b'.repeat(64));
    expect(key.keyJson).toBe('b'.repeat(64));
    const utf8Hex = [...new TextEncoder().encode('b'.repeat(64))].map(b => b.toString(16).padStart(2, '0')).join('');
    expect(key.keyHex).toBe('o:' + utf8Hex);
  });

  it('键预算：keyBytes 恒为 keyJson 的 UTF-8 字节，≤4096B（keys.go KeyMaxBytes）', () => {
    const key = makeSiteDataLogicalKey('field', [SITE_JAVDB, 'title', 'und']);
    expect(Array.from(new TextEncoder().encode(key.keyJson))).toEqual(Array.from(key.keyBytes));
    expect(key.sizeBytes).toBe(key.keyBytes.length);
  });

  it('指纹公式对照 Go fingerprints.go:11 注释字面：valueFingerprint=hex(SHA256(JCS(["value",1,v])))', async () => {
    const v = { text: '标题' };
    const jcs = '["value",1,{"text":"标题"}]';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jcs));
    const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    expect(valueFingerprint(v)).toBe(hex);
    const slot: unknown[] = ['field', 1, SITE_JAVDB, 'code', 'und'];
    const proofJcs = '["identity-proof",1,["field",1,["site",1,"javdb","movie","ABC-123"],"code","und"],[]]';
    const pd = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(proofJcs));
    expect(proofFingerprint(slot, [])).toBe([...new Uint8Array(pd)].map(b => b.toString(16).padStart(2, '0')).join(''));
  });
});
