/**
 * @file siteDataCrossEndVectors.test.ts
 * @description 跨端规范键向量对照（扩展侧）。唯一来源 = tests/fixtures/siteDataCrossEndKeyVectors.json，
 *   云端 internal/sitedata/crossend_vectors_test.go 读的是**同一份文件**（不是副本、不是抄写）。
 *   本文件把输入喂进扩展真实实现（makeSiteDataLogicalKey / makeSiteDataObservationKey /
 *   valueFingerprint / proofFingerprint / siteDataObservationId），逐条比对键文本、UTF-8 字节数、
 *   字节 hex、SHA-256 与接受/拒因——**比字节，不比形状**。
 *
 * 这一版取代 2026-11 那份"键形态对照"：旧版只比数组形状不比字节，且注释里的 keys.go 行号
 *   （keys.go:1290 / "keys.go 里有 SourceHeadKey"）已对不上 v2.0（keys.go 实际 325 行，
 *   HeadKey 在 event.go:90，ObservationEventKey 在 event.go:74）。过期引用比没测试更危险，
 *   所以行号注释全部撤掉，改成"两端共读同一份向量文件"。
 *   旧版 13 条的覆盖去向见 .trellis 报告 2026-12-02-cross-end-key-vectors.md 第 5 节。
 *
 * 已知单端差异（不在本端掩盖）：verdict=go-rejects 的条目扩展构造层放行，是同层次对照里
 *   登记过的事实（sameLayerGoVsExtProduction 字段写明生产层是否同拒；字段名 513B 那条是真不一致，
 *   见一致性报告 §6.1）。
 * @module tests/extension
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  jcsCanonicalize,
  proofFingerprint,
  sha256Hex,
  valueFingerprint,
  type JcsValue,
} from '@javdb/sync-protocol';
import {
  makeSiteDataLogicalKey,
  makeSiteDataObservationKey,
} from '../../apps/extension/src/shared/protocols/siteDataPartition';
import { siteDataObservationId } from '../../apps/extension/src/shared/protocols/siteDataObservation';
import {
  validateCandidateKey,
  validateSourceSlot,
  validateWorkKey,
} from '../../apps/extension/src/features/siteData/siteDataOperations';

/**
 * 出站生产校验层（siteDataOperations.ts）的同层次结论重算。
 * 返回 'reject' / 'accept'；该标签没有可独立调用的出站入口时返回 null（向量里必须标 unmeasured，
 * 不许标成已核实）。site 标签借 sourceSlot 里的 siteRef 走同一条校验（wire 上 siteRef 只出现在槽里）。
 */
function productionLayerVerdict(label: string, members: JcsValue[]): 'reject' | 'accept' | null {
  const run = (fn: () => void): 'reject' | 'accept' => {
    try {
      fn();
      return 'accept';
    } catch {
      return 'reject';
    }
  };
  switch (label) {
    case 'field':
      return run(() => validateSourceSlot(['field', 1, ...members], 'observe', 0));
    case 'site':
      return run(() => validateSourceSlot(['field', 1, ['site', 1, ...members], 'title', 'und'], 'observe', 0));
    case 'work':
      return run(() => validateWorkKey(['work', 1, ...members], 'workKey', 'observe', 0));
    case 'candidate':
      return run(() => validateCandidateKey(['candidate', 1, ...members], 'candidateKey', 'observe', 0));
    default:
      return null;
  }
}

interface SideExpectation {
  accept: boolean;
  err?: string;
  keyJson?: string;
  keyHex?: string;
  byteLength?: number;
  sha256?: string;
  preimage?: string;
}

interface KeyVector {
  id: string;
  group: string;
  note: string;
  verdict: string;
  categories: string[];
  label: string;
  members: JcsValue[];
  sameLayerGoVsExtProduction?: string;
  go: SideExpectation;
  ts: SideExpectation;
}

interface FingerprintVector {
  id: string;
  group: string;
  note: string;
  verdict: string;
  categories: string[];
  op: string;
  value?: JcsValue;
  sourceSlot?: JcsValue;
  identityFacts?: JcsValue;
  streamId?: string;
  sampleSeq?: number;
  observationId?: string;
  knownDifference?: string;
  go: SideExpectation;
  ts: SideExpectation;
}

interface CrossEndFixture {
  kind: string;
  revision: string;
  status: string;
  verdictCounts: Record<string, number>;
  coverage: { labels: string[]; categories: string[]; minVectors: number; minProductionMeasured?: number };
  relatedFixtures: {
    r12EncodingVectors: { repoPath: string; sha256: string; bytes: number; vectorIds: string[]; rejectIds: string[] };
  };
  keyVectors: KeyVector[];
  fingerprintVectors: FingerprintVector[];
}

const FIXTURE_PATH = resolve(__dirname, '../fixtures/siteDataCrossEndKeyVectors.json');
const fx = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as CrossEndFixture;

expect(fx.kind).toBe('cross-end-key-vectors');

/** 单端接受结果：键文本 + 字节数 + hex + SHA256 全部逐字比对（不比形状）。 */
function expectAccept(actual: SideExpectation, want: SideExpectation, id: string): void {
  expect(actual.keyJson, `${id}: 键文本（JCS 规范 UTF-8）`).toBe(want.keyJson);
  expect(actual.byteLength, `${id}: 键字节数`).toBe(want.byteLength);
  expect(actual.keyHex, `${id}: 键 UTF-8 字节 hex`).toBe(want.keyHex);
  expect(actual.sha256, `${id}: 键 SHA256`).toBe(want.sha256);
  // 键 hex 必须就是键文本的 UTF-8 字节（防"文本一套、字节一套"）
  expect(actual.keyHex, `${id}: keyHex 与 keyJson 的 UTF-8 字节不符`).toBe(
    bytesToHex(new TextEncoder().encode(actual.keyJson ?? '')),
  );
}

function runKeyVector(v: KeyVector): SideExpectation {
  const key = makeSiteDataLogicalKey(v.label, v.members);
  return {
    accept: true,
    keyJson: key.keyJson,
    byteLength: key.sizeBytes,
    keyHex: key.keyHex,
    sha256: sha256Hex(key.keyBytes),
  };
}

function runFingerprintVector(v: FingerprintVector): SideExpectation {
  if (v.op === 'valueFingerprint') {
    const value = v.value as JcsValue;
    return {
      accept: true,
      preimage: jcsCanonicalize(['value', 1, value]),
      sha256: valueFingerprint(value),
    };
  }
  if (v.op === 'proofFingerprint') {
    const slot = v.sourceSlot as JcsValue;
    const facts = v.identityFacts as JcsValue;
    return {
      accept: true,
      preimage: jcsCanonicalize(['identity-proof', 1, slot, facts]),
      sha256: proofFingerprint(slot, facts),
    };
  }
  if (v.op === 'observationId') {
    const slot = v.sourceSlot as JcsValue[];
    const streamId = v.streamId as string;
    return {
      accept: true,
      preimage: jcsCanonicalize(['observation-id', 1, streamId, slot, v.sampleSeq as number]),
      sha256: siteDataObservationId(streamId, slot, v.sampleSeq as number),
    };
  }
  if (v.op === 'observationRecordKey') {
    const key = makeSiteDataObservationKey(v.observationId as string);
    return {
      accept: true,
      preimage: key.keyJson,
      keyJson: key.keyJson,
      byteLength: key.sizeBytes,
      keyHex: bytesToHex(key.keyBytes),
    };
  }
  throw new Error(`unknown op ${v.op}`);
}

describe('跨端键向量：12 种逻辑键逐字节对照（唯一来源 siteDataCrossEndKeyVectors.json）', () => {
  it.each(fx.keyVectors)('$id（$label / $verdict）', (v) => {
    let actual: SideExpectation;
    try {
      actual = runKeyVector(v as KeyVector);
    } catch (e) {
      actual = { accept: false, err: e instanceof Error ? e.message : String(e) };
    }
    if (!v.ts.accept) {
      expect(actual.accept, `${v.id}: 期望扩展拒绝，实测接受（键=${actual.keyJson}）`).toBe(false);
      if (v.ts.err) expect(actual.err ?? '').toContain(v.ts.err);
      return;
    }
    if (!actual.accept) {
      throw new Error(`${v.id}: 期望扩展接受，实测拒绝：${actual.err}`);
    }
    expectAccept(actual, v.ts, v.id);
  });
});

describe('跨端键向量：指纹与观察身份逐字节对照', () => {
  it.each(fx.fingerprintVectors)('$id（$op / $verdict）', (v) => {
    let actual: SideExpectation;
    try {
      actual = runFingerprintVector(v as FingerprintVector);
    } catch (e) {
      actual = { accept: false, err: e instanceof Error ? e.message : String(e) };
    }
    if (!v.ts.accept) {
      expect(actual.accept, `${v.id}: 期望扩展拒绝，实测接受`).toBe(false);
      if (v.ts.err) expect(actual.err ?? '').toContain(v.ts.err);
      return;
    }
    if (!actual.accept) {
      throw new Error(`${v.id}: 期望扩展接受，实测拒绝：${actual.err}`);
    }
    expect(actual.preimage, `${v.id}: 规范前像`).toBe(v.ts.preimage);
    if (v.op === 'observationRecordKey') {
      expect(actual.byteLength, `${v.id}: 记录键字节数`).toBe(v.ts.byteLength);
      expect(actual.keyHex, `${v.id}: 记录键 hex`).toBe(v.ts.keyHex);
      // 旧版唯一保留的本地态断言：IDB 位置键 = 'o:' + 规范字节 hex（与云端 66B 表示不同，见 knownDifference）
      const key = makeSiteDataObservationKey(v.observationId as string);
      expect(key.keyHex).toBe(`o:${actual.keyHex}`);
      return;
    }
    expect(actual.sha256, `${v.id}: SHA256 摘要`).toBe(v.ts.sha256);
    // 摘要必须等于对期望前像取散列（防"前像一套、摘要一套"）
    expect(sha256Hex(new TextEncoder().encode(v.ts.preimage ?? '')), `${v.id}: 摘要与前像不自洽`).toBe(v.ts.sha256);
  });
});

describe('跨端键向量：唯一来源自身的口径闸', () => {
  const all = (): Array<KeyVector | FingerprintVector> => [...fx.keyVectors, ...fx.fingerprintVectors];

  // 生产层不再只是「记录本」：同层次结论每次跑测都重算一遍。
  // 补了字段名 512B 上限却没同步 D06-field-513 的结论，这条当场红。
  it('同层次闸：sameLayerGoVsExtProduction 必须由扩展出站生产校验层实测重算（不是抄录一致性报告）', () => {
    let measured = 0;
    for (const v of fx.keyVectors) {
      if (v.verdict !== 'go-rejects') continue;
      const actual = productionLayerVerdict(v.label, v.members);
      if (actual === null) continue; // 该标签没有可独立调用的出站入口，保留 unmeasured 标注
      measured += 1;
      const recorded = v.sameLayerGoVsExtProduction;
      expect(recorded, `${v.id}: 生产层已可实测，结论不能再留 unmeasured`).toBeTruthy();
      expect(recorded, `${v.id}: 生产层结论与实测不符（改了实现就要同批改向量）`).toBe(actual);
    }
    expect(measured, '可实测的生产层对照条数低于登记值 ⇒ 有人把闸拆了').toBeGreaterThanOrEqual(
      fx.coverage.minProductionMeasured ?? 15,
    );
  });

  it('覆盖闸：12 种键标签与全部类别都必须有向量（少一组即红，不许静默少测）', () => {
    const seenLabel = new Set(fx.keyVectors.map((v) => v.label));
    const seenCats = new Set(all().flatMap((v) => v.categories));
    expect(fx.coverage.labels.length).toBe(12);
    for (const label of fx.coverage.labels) {
      expect(seenLabel.has(label), `键标签 ${label} 无任何向量 ⇒ 覆盖缺失`).toBe(true);
    }
    for (const cat of fx.coverage.categories) {
      expect(seenCats.has(cat), `类别 ${cat} 无任何向量 ⇒ 覆盖缺失`).toBe(true);
    }
  });

  it('覆盖闸：条数必须等于 coverage.minVectors（删组要显式改数，不许悄悄少测）', () => {
    expect(all().length).toBe(fx.coverage.minVectors);
  });

  it('一致性闸：verdict 与实际 accept 相符，both-accept 条目两端期望必须逐字相同', () => {
    for (const v of all()) {
      const pair = [v.go.accept, v.ts.accept];
      if (v.verdict === 'both-accept') {
        expect(pair, `${v.id}: verdict 与 accept 不符`).toEqual([true, true]);
        expect(v.go, `${v.id}: both-accept 却两端不同`).toEqual(v.ts);
      } else if (v.verdict === 'both-accept-known-difference') {
        expect(pair, `${v.id}: verdict 与 accept 不符`).toEqual([true, true]);
        expect(v.knownDifference ?? '', `${v.id}: 两端不同却没写 knownDifference`).not.toBe('');
      } else if (v.verdict === 'both-reject') {
        expect(pair, `${v.id}: verdict 与 accept 不符`).toEqual([false, false]);
      } else if (v.verdict === 'go-rejects') {
        expect(pair, `${v.id}: verdict 与 accept 不符`).toEqual([false, true]);
        expect(v.sameLayerGoVsExtProduction, `${v.id}: go-rejects 必须标注生产层结论`).toBeTruthy();
      } else if (v.verdict === 'ts-rejects') {
        expect(pair, `${v.id}: verdict 与 accept 不符`).toEqual([true, false]);
      } else {
        throw new Error(`${v.id}: 未登记的 verdict=${v.verdict}`);
      }
    }
  });

  it('唯一来源闸：本文件与 siteDataJcs.test.ts 不得把期望值抄成字面量', () => {
    const scanned = ['siteDataCrossEndVectors.test.ts', 'siteDataJcs.test.ts', 'siteDataProfileVectors.test.ts'];
    const hex64 = /[0-9a-f]{64}/;
    for (const name of scanned) {
      const src = readFileSync(resolve(__dirname, name), 'utf8');
      expect(hex64.test(src), `${name}: 源码里出现 64 位 hex 期望值字面量 ⇒ 又开始抄向量了，改回读唯一来源`).toBe(false);
      expect(src, `${name}: 不再读跨端 fixture ⇒ 唯一来源被绕开`).toMatch(/siteData(CrossEndKeyVectors|R12EncodingVectors|R17ProofVectors|ProfileVectors)\.json/);
    }
  });

  it('唯一来源钉：编码向量 fixture（siteDataJcs.test.ts 与云端 jcs_test.go 共读那份）未被就地改', () => {
    const pin = fx.relatedFixtures.r12EncodingVectors;
    expect(pin.vectorIds.length).toBe(8);
    expect(pin.rejectIds.length).toBe(4);
    const buf = readFileSync(resolve(__dirname, '..', '..', pin.repoPath));
    expect(buf.length).toBe(pin.bytes);
    expect(sha256Hex(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))).toBe(pin.sha256);
  });
});
