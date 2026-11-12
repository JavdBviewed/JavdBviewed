/**
 * @file strictJson.ts
 * @description 新域 strict JSON 入口（token 层，母本§2.1.1 入口次序：原始字节 →
 *   UTF-8/资源限额 → 严格 token 层（重复成员/BOM/尾部数据拒绝）→ schema → JCS →
 *   指纹/幂等 hash → 业务写；禁止以 JSON.parse 为前门）。
 *   - feed/end 增量：多字节 UTF-8 序列、\u 十六进制、成员名重名判定跨 chunk 边界连续（D16/S17/S06/S10）
 *   - 重名成员在解码后判定（D04/D08）；字符串外 U+FEFF 拒绝（S10/S11），字符串内保留（S12）
 *   - 孤立代理拒绝（D10/S05/S07/S08/S09）；非法转义拒绝（D11）；尾部数据拒绝（D09）；无 UTF-16 自动探测（S13）
 *   - 数字：先判字面合法，再判非有限（S14）与整数超安全范围（J11/S16）
 *   - 节点计数：每值/每容器/每对象成员名各 1；depth 计容器层；bytes 计原始字节
 *   - countOnly 模式只校验与计数，不物化 AST（大文档流式计数用，archive 层大向量）
 * @module @javdb/sync-protocol
 */

export type StrictJsonErrorCode =
  | 'invalid-utf8'
  | 'bom'
  | 'trailing-data'
  | 'duplicate-field'
  | 'lone-surrogate'
  | 'invalid-escape'
  | 'invalid-number'
  | 'non-finite-number'
  | 'unsafe-integer'
  | 'depth-limit'
  | 'node-limit'
  | 'byte-limit'
  | 'incomplete'
  | 'syntax';

export class StrictJsonError extends Error {
  readonly code: StrictJsonErrorCode;
  /** 出错字节偏移（信息性，0 起始）。 */
  readonly offset: number;
  constructor(code: StrictJsonErrorCode, message: string, offset: number) {
    super(`strict-json: ${code} at offset ${offset}: ${message}`);
    this.name = 'StrictJsonError';
    this.code = code;
    this.offset = offset;
  }
}

export interface StrictJsonLimits {
  /** 容器嵌套层上限。默认 32（wire/record/archive 同 depth 预算）。 */
  maxDepth?: number;
  /** 节点上限（每值/每容器/每对象成员名各计 1）。默认 wire 65536；record 8192；archive 16777216。 */
  maxNodes?: number;
  /** 原始字节上限（record 层 65536）。默认不限。 */
  maxBytes?: number;
  /** 只校验与计数，不物化 AST。 */
  countOnly?: boolean;
}

export interface StrictJsonStats {
  /** 峰值容器深度。 */
  depth: number;
  /** 节点计数。 */
  nodes: number;
  /** 原始字节计数。 */
  bytes: number;
}

export type StrictJsonValue = number | string | boolean | null | StrictJsonValue[] | { [key: string]: StrictJsonValue };

type FrameKind = 'array' | 'object';

/**
 * 容器帧。object 的 phase：0=等 key（开头或逗号后）/1=key 后等冒号/2=冒号后等值/
 * 3=值后等逗号或 }/4=逗号后等 key；array 的 phase：0=等值（开头）/1=值后等逗号或 ]/2=逗号后等值。
 */
interface Frame {
  kind: FrameKind;
  phase: number;
  /** array 物化内容（countOnly 时 null）。 */
  items: StrictJsonValue[] | null;
  /** object 物化内容（countOnly 时 null）。 */
  object: { [key: string]: StrictJsonValue } | null;
  /** 当前对象成员名（值完成前挂起）。 */
  pendingKey: string | null;
  /** 对象成员名解码后去重集合。 */
  seenKeys: Set<string> | null;
}

const WHITESPACE = new Set<number>([0x20, 0x09, 0x0a, 0x0d]);
// \u 十六进制位值查表：小写段 0-9/a-f 的位置即位值（indexOf 大写会落在 16-21，不能用）
const HEX_LOWER = '0123456789abcdef';
const NUMBER_LITERAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;

function unitsToString(units: readonly number[]): string {
  let out = '';
  for (let i = 0; i < units.length; i += 0x2000) {
    out += String.fromCharCode.apply(null, units.slice(i, i + 0x2000) as number[]);
  }
  return out;
}

/** 增量 strict JSON 解码器：feed 任意字节块，end 校验完整文档并返回物化值。 */
export class StrictJsonDecoder {
  private readonly maxDepth: number;
  private readonly maxNodes: number;
  private readonly maxBytes: number;
  private readonly countOnly: boolean;

  private readonly utf8Tail: number[] = [];
  private readonly stack: Frame[] = [];
  private root: StrictJsonValue | undefined;
  private rootDone = false;

  private inString = false;
  private strAsKey = false;
  private strEscape = false;
  private strInHex = false;
  private strHexCount = 0;
  private readonly strHex: number[] = [];
  private readonly strUnits: number[] = [];

  private inNumber = false;
  private readonly numChars: string[] = [];

  private literalWord: string | null = null;
  private literalIdx = 0;

  private depth = 0;
  private peakDepth = 0;
  private nodes = 0;
  private bytes = 0;

  constructor(limits: StrictJsonLimits = {}) {
    this.maxDepth = limits.maxDepth ?? 32;
    this.maxNodes = limits.maxNodes ?? 65536;
    this.maxBytes = limits.maxBytes ?? Number.POSITIVE_INFINITY;
    this.countOnly = limits.countOnly ?? false;
  }

  /** 喂入一段原始字节。出错即抛 StrictJsonError（chunk 边界本身不判错）。 */
  feed(chunk: Uint8Array): void {
    for (let i = 0; i < chunk.length; i++) {
      this.bytes += 1;
      if (this.bytes > this.maxBytes) this.fail('byte-limit', `raw bytes exceed ${this.maxBytes}`, this.bytes - 1);
      this.pushByte(chunk[i]);
    }
  }

  /** 结束输入：要求恰好一个完整值、无尾部数据、无挂起序列。countOnly 时返回 undefined。 */
  end(): StrictJsonValue | undefined {
    if (this.utf8Tail.length > 0) this.fail('invalid-utf8', 'incomplete UTF-8 sequence at EOF', this.bytes);
    if (this.inString) this.fail('incomplete', 'unterminated string', this.bytes);
    if (this.strInHex) this.fail('incomplete', 'incomplete \\u escape', this.bytes);
    // 文档可以合法地以数字结尾：完成字面校验（非法字面 → invalid-number，
    // 非有限 → non-finite-number，超安全整数 → unsafe-integer）
    if (this.inNumber) this.finishNumber();
    if (this.literalWord !== null) this.fail('incomplete', 'incomplete literal', this.bytes);
    if (!this.rootDone) this.fail('incomplete', this.stack.length > 0 ? 'unclosed container' : 'no JSON value', this.bytes);
    return this.root;
  }

  /** 当前计数（depth 峰值/节点/字节）。 */
  stats(): StrictJsonStats {
    return { depth: this.peakDepth, nodes: this.nodes, bytes: this.bytes };
  }

  private fail(code: StrictJsonErrorCode, message: string, offset: number): never {
    throw new StrictJsonError(code, message, offset);
  }

  // ---------- UTF-8 层 ----------

  private pushByte(b: number): void {
    if (b < 0x80) {
      this.codePoint(b);
      return;
    }
    if (b >= 0xc2 && b <= 0xf4) {
      this.utf8Tail.push(b);
      return;
    }
    if (this.utf8Tail.length > 0 && (b & 0xc0) === 0x80) {
      this.utf8Tail.push(b);
      const lead = this.utf8Tail[0];
      const expected = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2;
      if (this.utf8Tail.length < expected) return;
      const seq = this.utf8Tail.splice(0);
      let cp = seq[0] & (seq[0] >= 0xf0 ? 0x07 : seq[0] >= 0xe0 ? 0x0f : 0x1f);
      for (let i = 1; i < seq.length; i++) cp = (cp << 6) | (seq[i] & 0x3f);
      if ((seq.length === 3 && cp < 0x800) || (seq.length === 4 && cp < 0x10000)
        || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        this.fail('invalid-utf8', 'invalid UTF-8 sequence (overlong/surrogate/out of range)', this.bytes - 1);
      }
      this.codePoint(cp);
      return;
    }
    this.fail('invalid-utf8', (b & 0xc0) === 0x80 ? 'unexpected continuation byte' : 'invalid leading byte', this.bytes - 1);
  }

  private codePoint(cp: number): void {
    if (this.inString) {
      this.pushStringCp(cp);
      return;
    }
    if (this.inNumber) {
      this.pushNumberCp(cp);
      return;
    }
    if (this.literalWord !== null) {
      this.pushLiteralCp(cp);
      return;
    }
    this.token(cp);
  }

  // ---------- token 层 ----------

  private token(cp: number): void {
    if (WHITESPACE.has(cp)) return;
    if (cp === 0xfeff) this.fail('bom', 'BOM/U+FEFF is not allowed outside strings', this.bytes - 1);
    if (this.rootDone) this.fail('trailing-data', 'token after root value', this.bytes - 1);
    const frame = this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
    if (frame === null) {
      this.startValue(cp);
      return;
    }
    if (frame.kind === 'array') {
      if (frame.phase === 0) {
        if (cp === 0x5d) {
          this.closeContainer();
          return;
        }
        this.startValue(cp);
        return;
      }
      if (frame.phase === 1) {
        if (cp === 0x2c) {
          frame.phase = 2;
          return;
        }
        if (cp === 0x5d) {
          this.closeContainer();
          return;
        }
        this.fail('syntax', 'expected "," or "]" in array', this.bytes - 1);
        return;
      }
      // phase 2：逗号后必须是值
      this.startValue(cp);
      return;
    }
    // object
    if (frame.phase === 0) {
      if (cp === 0x7d) {
        this.closeContainer();
        return;
      }
      if (cp === 0x22) {
        this.startString(true);
        return;
      }
      this.fail('syntax', 'expected string key or "}" in object', this.bytes - 1);
      return;
    }
    if (frame.phase === 1) {
      if (cp === 0x3a) {
        frame.phase = 2;
        return;
      }
      this.fail('syntax', 'expected ":" after object key', this.bytes - 1);
      return;
    }
    if (frame.phase === 2) {
      this.startValue(cp);
      return;
    }
    if (frame.phase === 3) {
      if (cp === 0x2c) {
        frame.phase = 4;
        return;
      }
      if (cp === 0x7d) {
        this.closeContainer();
        return;
      }
      this.fail('syntax', 'expected "," or "}" after object value', this.bytes - 1);
      return;
    }
    // phase 4：逗号后必须是 key
    if (cp === 0x22) {
      this.startString(true);
      return;
    }
    this.fail('syntax', 'expected string key after "," in object', this.bytes - 1);
  }

  private startValue(cp: number): void {
    if (cp === 0x5b || cp === 0x7b) {
      this.openContainer(cp === 0x5b ? 'array' : 'object');
      return;
    }
    if (cp === 0x22) {
      this.startString(false);
      return;
    }
    if (cp === 0x2d || (cp >= 0x30 && cp <= 0x39)) {
      this.inNumber = true;
      this.numChars.length = 0;
      this.numChars.push(String.fromCharCode(cp));
      return;
    }
    if (cp === 0x74 || cp === 0x66 || cp === 0x6e) {
      this.literalWord = cp === 0x74 ? 'true' : cp === 0x66 ? 'false' : 'null';
      this.literalIdx = 1;
      return;
    }
    this.fail('syntax', `unexpected character 0x${cp.toString(16)}`, this.bytes - 1);
  }

  private openContainer(kind: FrameKind): void {
    if (this.depth + 1 > this.maxDepth) this.fail('depth-limit', `container depth exceeds ${this.maxDepth}`, this.bytes - 1);
    this.depth += 1;
    if (this.depth > this.peakDepth) this.peakDepth = this.depth;
    this.countNode();
    this.stack.push({
      kind,
      phase: 0,
      items: !this.countOnly && kind === 'array' ? [] : null,
      object: !this.countOnly && kind === 'object' ? {} : null,
      pendingKey: null,
      seenKeys: kind === 'object' ? new Set<string>() : null,
    });
  }

  private closeContainer(): void {
    const frame = this.stack.pop();
    if (frame === undefined) this.fail('syntax', 'unbalanced "]" or "}"', this.bytes - 1);
    if (frame.kind === 'object' && (frame.phase === 1 || frame.phase === 2 || frame.phase === 4)) {
      this.fail('syntax', 'object member value missing before "}"', this.bytes - 1);
    }
    this.depth -= 1;
    if (this.countOnly) {
      this.advanceParent();
      return;
    }
    const value: StrictJsonValue = frame.kind === 'array' ? (frame.items ?? []) : (frame.object ?? {});
    if (this.stack.length === 0) {
      this.root = value;
      this.rootDone = true;
      return;
    }
    this.attachValue(value);
  }

  /** 标量值完成后的挂载（计数 + 挂父级）。 */
  private completeValue(v: StrictJsonValue): void {
    this.countNode();
    if (this.stack.length === 0) {
      this.root = v;
      this.rootDone = true;
      return;
    }
    this.attachValue(v);
  }

  private attachValue(v: StrictJsonValue): void {
    const parent = this.stack[this.stack.length - 1];
    if (parent.kind === 'array') {
      if (parent.items) parent.items.push(v);
      parent.phase = 1;
      return;
    }
    if (parent.pendingKey === null) this.fail('syntax', 'object member value without member name', this.bytes - 1);
    if (parent.object) parent.object[parent.pendingKey] = v;
    parent.pendingKey = null;
    parent.phase = 3;
  }

  private advanceParent(): void {
    if (this.stack.length === 0) {
      this.rootDone = true;
      return;
    }
    const parent = this.stack[this.stack.length - 1];
    if (parent.kind === 'array') {
      parent.phase = 1;
      return;
    }
    parent.pendingKey = null;
    parent.phase = 3;
  }

  private countNode(): void {
    this.nodes += 1;
    if (this.nodes > this.maxNodes) this.fail('node-limit', `node count exceeds ${this.maxNodes}`, this.bytes - 1);
  }

  // ---------- 字符串 ----------

  private startString(asKey: boolean): void {
    this.inString = true;
    this.strAsKey = asKey;
    this.strEscape = false;
    this.strInHex = false;
    this.strHexCount = 0;
    this.strUnits.length = 0;
  }

  private pushStringCp(cp: number): void {
    // \u 十六进制收集优先（跨 chunk 边界连续）
    if (this.strInHex) {
      const ch = String.fromCharCode(cp);
      const lower = ch.toLowerCase();
      const h = HEX_LOWER.indexOf(lower);
      if (h < 0) this.fail('invalid-escape', 'invalid \\u hexadecimal digit', this.bytes - 1);
      this.strHex.push(h);
      this.strHexCount += 1;
      if (this.strHexCount === 4) {
        this.strInHex = false;
        this.pushStringUnit((this.strHex[0] << 12) | (this.strHex[1] << 8) | (this.strHex[2] << 4) | this.strHex[3]);
        this.strHex.length = 0;
      }
      return;
    }
    if (this.strEscape) {
      this.strEscape = false;
      switch (cp) {
        case 0x22: this.pushStringUnit(0x22); break;
        case 0x5c: this.pushStringUnit(0x5c); break;
        case 0x2f: this.pushStringUnit(0x2f); break;
        case 0x62: this.pushStringUnit(0x08); break;
        case 0x66: this.pushStringUnit(0x0c); break;
        case 0x6e: this.pushStringUnit(0x0a); break;
        case 0x72: this.pushStringUnit(0x0d); break;
        case 0x74: this.pushStringUnit(0x09); break;
        case 0x75: this.strInHex = true; this.strHexCount = 0; this.strHex.length = 0; return;
        default: this.fail('invalid-escape', 'invalid JSON escape', this.bytes - 1);
      }
      return;
    }
    if (cp === 0x5c) {
      this.strEscape = true;
      return;
    }
    if (cp === 0x22) {
      this.finishString();
      return;
    }
    if (cp < 0x20) this.fail('syntax', 'unescaped control character in string', this.bytes - 1);
    // UTF-8 码点 → UTF-16 码元（增补平面拆代理对；UTF-8 层已拒代理区/过短序列，
    // 故此路径不可能产生孤立代理）
    if (cp > 0xffff) {
      const n = cp - 0x10000;
      this.pushStringUnit(0xd800 + (n >> 10));
      this.pushStringUnit(0xdc00 + (n & 0x3ff));
      return;
    }
    this.pushStringUnit(cp);
  }

  /** 写入一个 UTF-16 码元；孤立代理（高后非低、低前非高）即拒（D10/S07/S08/S09）。 */
  private pushStringUnit(u: number): void {
    const len = this.strUnits.length;
    if (len > 0) {
      const last = this.strUnits[len - 1];
      if (last >= 0xd800 && last <= 0xdbff && (u < 0xdc00 || u > 0xdfff)) {
        this.fail('lone-surrogate', 'high surrogate not immediately followed by low surrogate', this.bytes - 1);
      }
    }
    if (u >= 0xdc00 && u <= 0xdfff) {
      const last = len > 0 ? this.strUnits[len - 1] : 0;
      if (last < 0xd800 || last > 0xdbff) {
        this.fail('lone-surrogate', 'low surrogate without preceding high surrogate', this.bytes - 1);
      }
    }
    this.strUnits.push(u);
  }

  private finishString(): void {
    this.inString = false;
    const len = this.strUnits.length;
    if (len > 0) {
      const last = this.strUnits[len - 1];
      if (last >= 0xd800 && last <= 0xdbff) {
        this.fail('lone-surrogate', 'high surrogate at end of string', this.bytes - 1);
      }
    }
    const text = unitsToString(this.strUnits);
    this.strUnits.length = 0;
    if (this.strAsKey) {
      const frame = this.stack[this.stack.length - 1];
      if (frame === undefined || frame.kind !== 'object') this.fail('syntax', 'string key outside object', this.bytes - 1);
      // 解码后重名判定（D04/D08）
      if (frame.seenKeys !== null && frame.seenKeys.has(text)) {
        this.fail('duplicate-field', `duplicate member name "${text}"`, this.bytes - 1);
      }
      if (frame.seenKeys !== null) frame.seenKeys.add(text);
      this.countNode();
      frame.pendingKey = text;
      frame.phase = 1;
      return;
    }
    this.completeValue(text);
  }

  // ---------- 数字与字面量 ----------

  private pushNumberCp(cp: number): void {
    const ch = String.fromCharCode(cp);
    const s = this.numChars.join('');
    if (cp >= 0x30 && cp <= 0x39) {
      this.numChars.push(ch);
      return;
    }
    if (cp === 0x2d && this.numChars.length === 0) {
      this.numChars.push('-');
      return;
    }
    if (cp === 0x2e) {
      if (s.length === 0 || s === '-' || s.includes('.') || s.includes('e') || s.includes('E')) {
        this.fail('invalid-number', 'invalid number character "."', this.bytes - 1);
      }
      this.numChars.push('.');
      return;
    }
    if (cp === 0x65 || cp === 0x45) {
      if (s.length === 0 || s === '-' || s.endsWith('.') || s.includes('e') || s.includes('E')) {
        this.fail('invalid-number', 'invalid number character "e"', this.bytes - 1);
      }
      this.numChars.push(ch);
      return;
    }
    if (cp === 0x2b) {
      if (!s.endsWith('e') && !s.endsWith('E')) this.fail('invalid-number', 'invalid number character "+"', this.bytes - 1);
      this.numChars.push('+');
      return;
    }
    // 数字结束，当前字符交回 token 层
    this.finishNumber();
    this.token(cp);
  }

  private finishNumber(): void {
    const raw = this.numChars.join('');
    this.inNumber = false;
    if (!NUMBER_LITERAL.test(raw)) this.fail('invalid-number', `invalid number literal "${raw}"`, this.bytes - 1);
    const n = Number(raw);
    if (!Number.isFinite(n)) this.fail('non-finite-number', `number "${raw}" is not finite`, this.bytes - 1);
    const isIntegerLiteral = !raw.includes('.') && !raw.includes('e') && !raw.includes('E');
    if (isIntegerLiteral && !Number.isSafeInteger(n)) {
      this.fail('unsafe-integer', `integer "${raw}" exceeds safe integer range`, this.bytes - 1);
    }
    this.completeValue(n);
  }

  private pushLiteralCp(cp: number): void {
    const word = this.literalWord;
    if (word === null) return;
    if (String.fromCharCode(cp) === word[this.literalIdx]) {
      this.literalIdx += 1;
      if (this.literalIdx >= word.length) {
        this.literalWord = null;
        this.completeValue(word === 'true' ? true : word === 'false' ? false : null);
      }
      return;
    }
    this.fail('syntax', `invalid literal (expected "${word}")`, this.bytes - 1);
  }
}

/** 一次性 strict 解析（完整字节）。countOnly 时 value 为 undefined。 */
export function strictParse(input: Uint8Array, limits: StrictJsonLimits = {}): { value?: StrictJsonValue; stats: StrictJsonStats } {
  const decoder = new StrictJsonDecoder(limits);
  decoder.feed(input);
  const value = decoder.end();
  return { value, stats: decoder.stats() };
}

/** 创建增量解码器（feed 分块 + end）。 */
export function createStrictJsonDecoder(limits: StrictJsonLimits = {}): StrictJsonDecoder {
  return new StrictJsonDecoder(limits);
}
