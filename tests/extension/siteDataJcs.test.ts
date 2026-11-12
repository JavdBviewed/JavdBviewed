/**
 * @file siteDataJcs.test.ts
 * @description 新域 JCS 规范编码与指纹向量测试（r1.2 编码向量 J01–J07、r1.7 proof 向量）。
 *   - J01–J07：expectedCanonicalUtf8 字面 + expectedByteLength + expectedSha256
 *     （包内纯 TS SHA-256，跨环境一致，不依赖 webcrypto）
 *   - J08–J11 为 strict 入口拒绝向量，在 siteDataStrictJson.test.ts 断言
 *   - r1.7 proof：["identity-proof",1,sourceSlot,identityFacts] 编码与 SHA-256
 *   - J04 的孤立代理键（U+E000）在 fixture 内为 \u 转义；本测试用 String.fromCharCode
 *     显式构造，源码不写字面孤立代理
 * @module tests/extension
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  jcsCanonicalize,
  jcsCanonicalBytes,
  sha256Hex,
  valueFingerprint,
  proofFingerprint,
  type JcsValue,
} from '@javdb/sync-protocol';

interface R12Vector {
  id: string;
  note: string;
  inputJson: string;
  expectedCanonicalUtf8: string;
  expectedByteLength: number;
  expectedSha256: string;
}

interface R12Fixture {
  vectors: R12Vector[];
  rejectVectors: { id: string; inputJson: string; reason: string }[];
}

const r12 = JSON.parse(readFileSync(resolve(__dirname, '../fixtures/siteDataR12EncodingVectors.json'), 'utf8')) as R12Fixture;

interface R17Fixture {
  sourceSlot: JcsValue;
  proofs: {
    label: string;
    identityFacts: JcsValue;
    expectedCanonicalPreimage: string;
    expectedSha256: string;
  }[];
}

const r17 = JSON.parse(readFileSync(resolve(__dirname, '../fixtures/siteDataR17ProofVectors.json'), 'utf8')) as R17Fixture;

describe('siteData JCS encoding vectors (r1.2)', () => {
  it.each(r12.vectors)('$id: $note', (v) => {
    // fixture 的 inputJson 为普通 JSON（此处 JSON.parse 仅取等值数据；
    // 新域生产入口禁止以此替代 strict 层，strict 层行为在 siteDataStrictJson.test.ts 断言）
    const value = JSON.parse(v.inputJson) as JcsValue;
    const canonical = jcsCanonicalize(value);
    expect(canonical).toBe(v.expectedCanonicalUtf8);
    const bytes = jcsCanonicalBytes(value);
    expect(bytes.length).toBe(v.expectedByteLength);
    expect(sha256Hex(bytes)).toBe(v.expectedSha256);
  });

  it('J04: lone surrogate key encodes surrogatepass 3 bytes', () => {
    const loneHigh = String.fromCharCode(0xe000);
    const bytes = jcsCanonicalBytes({ [loneHigh]: 1, '😀': 2, a: 3 });
    expect(bytes.length).toBe(24);
  });
});

describe('siteData proof fingerprints (r1.7)', () => {
  it.each(r17.proofs)('$label: canonical preimage and SHA-256', (p) => {
    const preimage = jcsCanonicalize(['identity-proof', 1, r17.sourceSlot, p.identityFacts] as JcsValue);
    expect(preimage).toBe(p.expectedCanonicalPreimage);
    expect(sha256Hex(jcsCanonicalBytes(['identity-proof', 1, r17.sourceSlot, p.identityFacts] as JcsValue))).toBe(p.expectedSha256);
    // 指纹原语与向量同一字面
    expect(proofFingerprint(r17.sourceSlot, p.identityFacts)).toBe(p.expectedSha256);
  });
});

describe('siteData valueFingerprint primitive', () => {
  it('computes ["value",1,v] JCS SHA-256 in lowercase 64-hex', () => {
    const fp = valueFingerprint('123:456');
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    const expected = sha256Hex(jcsCanonicalBytes(['value', 1, '123:456']));
    expect(fp).toBe(expected);
  });

  it('is stable for unordered object input (key order normalized)', () => {
    const a = valueFingerprint({ b: 2, a: 1 });
    const b = valueFingerprint({ a: 1, b: 2 });
    expect(a).toBe(b);
  });
});
