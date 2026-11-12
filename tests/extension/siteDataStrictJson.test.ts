/**
 * @file siteDataStrictJson.test.ts
 * @description 新域 strict JSON 入口向量测试（r1.3 raw 向量 D01–D16、r1.4 流式向量
 *   S01–S18/DEPTH-31..33/NODES-*、r1.2 拒绝向量 J08–J11）。
 *   - D/S 向量按 byteChunksHex 逐块 feed（chunk 边界本身不判错）；
 *   - 生成器向量用 countOnly 模式（streamWithoutMaterializing）
 *   - S06 字面 = {"v":"\uD83D\uDE00"}，代理对跨 token/chunk 边界拆分
 *     （\uD8|3D 跨 chunk1/2，\uDE|00 跨 chunk3/4），按 reason 断言接受
 * @module tests/extension
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  StrictJsonError,
  strictParse,
  createStrictJsonDecoder,
  type StrictJsonLimits,
  type StrictJsonValue,
} from '@javdb/sync-protocol';

interface RawVector {
  id: string;
  inputJson?: string;
  inputHex?: string;
  inputChunks?: string[];
  expectedRawAccepted: boolean;
  reason: string;
}

interface R13Fixture {
  vectors: RawVector[];
}

interface StreamingVector {
  id: string;
  byteChunksHex?: string[];
  generator?: { kind: string; depth?: number; count?: number; streamWithoutMaterializing?: boolean };
  expectedAcceptedAtRelevantLayer: boolean;
  expectedDepth?: number;
  expectedNodes?: number;
  reason: string;
  finalEOF?: boolean;
}

interface R14Fixture {
  limits: { maxDepth: number; wireNodes: number; recordNodes: number; archiveNodesProposedPendingM4: number };
  vectors: StreamingVector[];
}

const r13 = JSON.parse(readFileSync(resolve(__dirname, '../fixtures/siteDataR13RawJsonVectors.json'), 'utf8')) as R13Fixture;
const r14 = JSON.parse(readFileSync(resolve(__dirname, '../fixtures/siteDataR14StreamingJsonVectors.json'), 'utf8')) as R14Fixture;

function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length === 0) return new Uint8Array(0);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function chunksOf(v: RawVector): Uint8Array[] {
  if (v.inputChunks) return v.inputChunks.map(utf8Bytes);
  if (v.inputHex) return [hexToBytes(v.inputHex)];
  return [utf8Bytes(v.inputJson ?? '')];
}

/** 逐块 feed；返回 error code（null=接受）。 */
function decodeChunks(chunks: Uint8Array[], limits?: StrictJsonLimits): { code: string | null; stats: { depth: number; nodes: number; bytes: number } | null; value?: StrictJsonValue } {
  const decoder = createStrictJsonDecoder(limits);
  let code: string | null = null;
  try {
    for (const c of chunks) decoder.feed(c);
    const value = decoder.end();
    return { code: null, stats: decoder.stats(), value };
  } catch (e) {
    code = e instanceof StrictJsonError ? e.code : String(e);
    return { code, stats: null };
  }
}

// ---------- r1.3 raw 向量 ----------

describe('siteData strict raw vectors (r1.3)', () => {
  it.each(r13.vectors)('$id: $reason', (v) => {
    const { code, value } = decodeChunks(chunksOf(v));
    if (v.expectedRawAccepted) {
      expect(code, `expected accept, got ${code}`).toBeNull();
      return;
    }
    expect(code, `expected reject, got accept`).not.toBeNull();
    if (value === undefined && code !== null && !v.inputChunks) {
      // 单块向量同时验证 strictParse 一次性入口
      const single = chunksOf(v)[0];
      expect(() => strictParse(single)).toThrow(StrictJsonError);
    }
  });

  it('D01: duplicate same-value member rejected before overwrite', () => {
    const { code } = decodeChunks([utf8Bytes('{"value":1,"value":1}')]);
    expect(code).toBe('duplicate-field');
  });

  it('D04: decoded name duplicate via \\u0076', () => {
    const { code } = decodeChunks([utf8Bytes('{"value":1,"\\u0076alue":2}')]);
    expect(code).toBe('duplicate-field');
  });

  it('D08: supplementary character duplicate member', () => {
    const { code } = decodeChunks([utf8Bytes('{"😀":1,"\\ud83d\\ude00":2}')]);
    expect(code).toBe('duplicate-field');
  });

  it('D09: trailing second value', () => {
    const { code } = decodeChunks([utf8Bytes('{"value":1}{"value":2}')]);
    expect(code).toBe('trailing-data');
  });

  it('D10: lone escaped surrogate in value', () => {
    const { code } = decodeChunks([utf8Bytes('{"value":"\\ud800"}')]);
    expect(code).toBe('lone-surrogate');
  });

  it('D11: invalid JSON escape', () => {
    const { code } = decodeChunks([utf8Bytes('{"value":"\\x41"}')]);
    expect(code).toBe('invalid-escape');
  });

  it('D13: surrounding whitespace accepted', () => {
    const { code, value } = decodeChunks([utf8Bytes(' \n{"value":1}\t\r\n')]);
    expect(code).toBeNull();
    expect(value).toEqual({ value: 1 });
  });

  it('D15: invalid UTF-8 byte 0xff', () => {
    const { code } = decodeChunks([hexToBytes('7b2276616c7565223a22ff227d')]);
    expect(code).toBe('invalid-utf8');
  });

  it('D16: duplicate member across chunk boundary', () => {
    const { code } = decodeChunks(r13.vectors.find((x) => x.id === 'D16')!.inputChunks!.map(utf8Bytes));
    expect(code).toBe('duplicate-field');
  });
});

// ---------- r1.2 拒绝向量（strict 层） ----------

describe('siteData strict reject vectors (r1.2)', () => {
  it('J08: duplicate object property', () => {
    expect(() => strictParse(utf8Bytes('{"a":1,"a":2}'))).toThrow(StrictJsonError);
    const { code } = decodeChunks([utf8Bytes('{"a":1,"a":2}')]);
    expect(code).toBe('duplicate-field');
  });

  it('J09: lone surrogate in array value', () => {
    const { code } = decodeChunks([utf8Bytes('["value",1,"\\ud800"]')]);
    expect(code).toBe('lone-surrogate');
  });

  it('J10: NaN literal is not JSON', () => {
    const { code } = decodeChunks([utf8Bytes('["value",1,NaN]')]);
    expect(code).toBe('syntax');
  });

  it('J11: unsafe integer rejected at raw layer', () => {
    const { code } = decodeChunks([utf8Bytes('{"baseRevision":9007199254740992}')]);
    expect(code).toBe('unsafe-integer');
  });
});

// ---------- r1.4 流式向量 ----------

describe('siteData strict streaming vectors (r1.4)', () => {
  it.each(
    r14.vectors.filter((v) => v.byteChunksHex !== undefined),
  )('$id: $reason', (v) => {
    const chunks = v.byteChunksHex!.map(hexToBytes);
    const { code } = decodeChunks(chunks);
    if (v.expectedAcceptedAtRelevantLayer) {
      expect(code, `expected accept, got ${code}`).toBeNull();
      return;
    }
    expect(code, 'expected reject').not.toBeNull();
  });

  it('S03: incomplete UTF-8 at EOF is invalid-utf8, chunk boundary itself clean', () => {
    const chunks = ['7b2276223a22', 'f09f98'].map(hexToBytes);
    const decoder = createStrictJsonDecoder();
    expect(() => {
      decoder.feed(chunks[0]);
      decoder.feed(chunks[1]);
      decoder.end();
    }).toThrow(StrictJsonError);
  });

  it('S04: invalid continuation after lead byte', () => {
    const { code } = decodeChunks(['7b2276223a22', 'e6', '41', '227d'].map(hexToBytes));
    expect(code).toBe('invalid-utf8');
  });

  it('S05: UTF-8 encoded surrogate rejected (eda080)', () => {
    const { code } = decodeChunks(['7b2276223a22', 'eda080', '227d'].map(hexToBytes));
    expect(code).toBe('invalid-utf8');
  });

  it('S06: escaped surrogate pair split across token/chunk boundaries accepted', () => {
    // 字面 = {"v":"\uD83D\uDE00"}；\uD8 的 hex 尾 3D 落 chunk2，\uDE 的 hex 尾 00 落 chunk4
    const { code, value } = decodeChunks(['7b2276223a225c754438', '33445c', '754445', '3030227d'].map(hexToBytes));
    expect(code).toBeNull();
    expect((value as { v: string }).v).toBe('😀');
  });

  it('S07: escaped lone high surrogate', () => {
    const { code } = decodeChunks(['7b2276223a225c7544383344', '227d'].map(hexToBytes));
    expect(code).toBe('lone-surrogate');
  });

  it('S08: escaped lone low surrogate', () => {
    const { code } = decodeChunks(['7b2276223a225c75', '44453030227d'].map(hexToBytes));
    expect(code).toBe('lone-surrogate');
  });

  it('S09: high surrogate not immediately paired', () => {
    const { code } = decodeChunks(['7b2276223a225c7544383344', '585c7544453030227d'].map(hexToBytes));
    expect(code).toBe('lone-surrogate');
  });

  it('S10: initial UTF-8 BOM rejected even when split across chunks', () => {
    const { code } = decodeChunks(['ef', 'bb', 'bf', '7b2276223a317d'].map(hexToBytes));
    expect(code).toBe('bom');
  });

  it('S11: BOM after whitespace rejected (not JSON whitespace)', () => {
    const { code } = decodeChunks(['20', 'efbbbf', '7b2276223a317d'].map(hexToBytes));
    expect(code).toBe('bom');
  });

  it('S12: U+FEFF inside string preserved', () => {
    const { code, value } = decodeChunks(['7b2276223a22', 'efbbbf', '227d'].map(hexToBytes));
    expect(code).toBeNull();
    expect(value).toEqual({ v: '﻿' });
  });

  it('S13: no UTF-16 auto-detection (fffe lead byte invalid UTF-8)', () => {
    const { code } = decodeChunks(['fffe', '7b002200760022003a0031007d00'].map(hexToBytes));
    expect(code).toBe('invalid-utf8');
  });

  it('S14: lexically valid 1e400 is non-finite, rejected', () => {
    const { code } = decodeChunks(['7b2276223a3165', '3430307d'].map(hexToBytes));
    expect(code).toBe('non-finite-number');
  });

  it('S15: safe integer upper bound accepted', () => {
    const { code, value } = decodeChunks([
      '7b227265766973696f6e223a393030373139393235343734303939',
      '317d',
    ].map(hexToBytes));
    expect(code).toBeNull();
    expect(value).toEqual({ revision: 9007199254740991 });
  });

  it('S16: integer above safe bound rejected', () => {
    const { code } = decodeChunks([
      '7b227265766973696f6e223a393030373139393235343734303939',
      '327d',
    ].map(hexToBytes));
    expect(code).toBe('unsafe-integer');
  });

  it('S17: duplicate decoded member name across chunks', () => {
    const { code } = decodeChunks(['7b2276223a312c', '225c753030', '3736223a327d'].map(hexToBytes));
    expect(code).toBe('duplicate-field');
  });

  it('S18: empty chunks are not EOF; valid final document', () => {
    const { code, value } = decodeChunks(['7b', '', '2276223a317d', ''].map(hexToBytes));
    expect(code).toBeNull();
    expect(value).toEqual({ v: 1 });
  });
});

// ---------- r1.4 生成器向量（countOnly 流式） ----------

function generatorChunks(g: { kind: string; depth?: number; count?: number }): { chunks: Uint8Array[]; expectedDepth: number; expectedNodes: number } {
  if (g.kind === 'nested-arrays-around-zero') {
    const text = '['.repeat(g.depth!) + '0' + ']'.repeat(g.depth!);
    const raw = utf8Bytes(text);
    // 单块即完整；分块喂入验证增量路径
    const mid = Math.floor(raw.length / 2);
    return { chunks: [raw.slice(0, mid), raw.slice(mid)], expectedDepth: g.depth!, expectedNodes: g.depth! + 1 };
  }
  if (g.kind === 'array-of-null') {
    const n = g.count!;
    const parts: string[] = [];
    parts.push('[');
    for (let i = 0; i < n; i++) parts.push(i === 0 ? 'null' : ',null');
    parts.push(']');
    const text = parts.join('');
    const raw = utf8Bytes(text);
    return { chunks: [raw], expectedDepth: 1, expectedNodes: n + 1 };
  }
  throw new Error(`unknown generator ${g.kind}`);
}

describe('siteData strict generator vectors (r1.4, countOnly)', () => {
  it.each(
    r14.vectors.filter((v) => v.generator !== undefined),
  )('$id: $reason', (v) => {
    const g = v.generator!;
    const { chunks, expectedDepth, expectedNodes } = generatorChunks(g);
    expect(expectedDepth).toBe(v.expectedDepth);
    expect(expectedNodes).toBe(v.expectedNodes);
    const nodeLimit = v.id.includes('archive') ? r14.limits.archiveNodesProposedPendingM4 : v.id.includes('record') ? r14.limits.recordNodes : r14.limits.wireNodes;
    const limits: StrictJsonLimits = { maxDepth: r14.limits.maxDepth, maxNodes: nodeLimit, countOnly: true };
    // 边界向量：接受时 nodes 恰好 = expectedNodes；拒绝时 node-limit
    const { code, stats } = decodeChunks(chunks, limits);
    if (v.expectedAcceptedAtRelevantLayer) {
      expect(code, `expected accept, got ${code}`).toBeNull();
      expect(stats!.depth).toBe(v.expectedDepth);
      expect(stats!.nodes).toBe(v.expectedNodes);
    } else {
      expect(code).toBe(v.id.startsWith('DEPTH') ? 'depth-limit' : 'node-limit');
    }
  });
});

// ---------- 计数与限额语义 ----------

describe('siteData strict counting semantics', () => {
  it('counts one node per value/container/member name', () => {
    // {"a":1,"b":[2,3]}：值 a=1,b=[2,3] 共 3 个 + 容器对象/数组 2 个 + 成员名 a,b 2 个 = 7；原文 17 字节
    const { stats } = decodeChunks([utf8Bytes('{"a":1,"b":[2,3]}')]);
    expect(stats).toEqual({ depth: 2, nodes: 7, bytes: 17 });
  });

  it('depth counts container layers only', () => {
    const { stats } = decodeChunks([utf8Bytes('[[[1]]]')]);
    expect(stats.depth).toBe(3);
  });

  it('byte limit (record 65536) rejects over-limit input', () => {
    const raw = utf8Bytes('"' + 'a'.repeat(70000) + '"');
    const { code } = decodeChunks([raw], { maxBytes: 65536 });
    expect(code).toBe('byte-limit');
  });

  it('record layer: 8192 nodes accepted, 8193 rejected', () => {
    const ok = utf8Bytes('[' + 'null' + ',null'.repeat(8190) + ']'); // 1+8190+1 = 8192 节点（恰好记录层上限）
    const { code: codeOk, stats } = decodeChunks([ok], { maxNodes: r14.limits.recordNodes, countOnly: true });
    expect(codeOk).toBeNull();
    expect(stats!.nodes).toBe(8192);

    const over = utf8Bytes('[' + 'null' + ',null'.repeat(8191) + ']'); // 1+8191+1 = 8193 节点
    const { code } = decodeChunks([over], { maxNodes: r14.limits.recordNodes, countOnly: true });
    expect(code).toBe('node-limit');
  });

  it('materialized parse rejects duplicate field before ordinary JSON.parse semantics', () => {
    // 普通 JSON.parse 会静默覆盖 {"a":1,"a":2} → {a:2}；strict 层必须拒绝
    expect(() => strictParse(utf8Bytes('{"a":1,"a":2}'))).toThrow(StrictJsonError);
  });

  it('unclosed container at EOF is incomplete', () => {
    const { code } = decodeChunks([utf8Bytes('[1,2')]);
    expect(code).toBe('incomplete');
  });

  it('empty input is incomplete (no value)', () => {
    const { code } = decodeChunks([new Uint8Array(0)]);
    expect(code).toBe('incomplete');
  });

  it('unbalanced close bracket rejected', () => {
    expect(decodeChunks([utf8Bytes('[1}')] ).code).toBe('syntax');
    expect(decodeChunks([utf8Bytes('{1]')]).code).toBe('syntax');
  });

  it('number literal boundaries', () => {
    // strict 层保留 JS 数字 -0（JSON 字面合法）；JCS 编码层才归一为 0（J03 已断言）
    expect(Object.is(decodeChunks([utf8Bytes('-0')]).value, -0)).toBe(true);
    expect(decodeChunks([utf8Bytes('1e400')]).code).toBe('non-finite-number');
    expect(decodeChunks([utf8Bytes('.5')]).code).toBe('syntax');
    expect(decodeChunks([utf8Bytes('1.')]).code).toBe('invalid-number');
    expect(decodeChunks([utf8Bytes('1e')]).code).toBe('invalid-number');
    expect(decodeChunks([utf8Bytes('01')]).code).toBe('invalid-number');
  });

  it('literal mismatch rejected', () => {
    expect(decodeChunks([utf8Bytes('truee')]).code).toBe('trailing-data');
    expect(decodeChunks([utf8Bytes('nulll')]).code).toBe('trailing-data');
    expect(decodeChunks([utf8Bytes('tru')]).code).toBe('incomplete');
  });
});
