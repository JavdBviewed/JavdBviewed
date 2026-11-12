/**
 * @file jcs.ts
 * @description RFC 8785 JCS 规范编码器（RFC8785-style，键按 UTF-16 码元序递归排序、
 *   数字最小形式、字符串原样不做 NFC/NFKC）。
 *   输入值来自 strict 解析层（无重复成员、无 NaN/Infinity、无超安全整数、字符串可为
 *   含孤立代理的 JS 字符串——与跨语言向量 J04 对齐，按 surrogatepass 输出 UTF-8）。
 * @module @javdb/sync-protocol
 */

const HEX_DIGITS = '0123456789abcdef';

/** JCS 字符串序列化：U+0000–U+001F 中 \b\t\n\f\r 用短转义，其余控制字符小写 \uhhhh；
 *  仅 U+005C 与 U+0022 转义；其余码点（含 U+007F 与全部非 ASCII）原样输出。 */
export function jcsEncodeString(codeUnits: readonly number[]): string {
  let out = '"';
  for (const cu of codeUnits) {
    switch (cu) {
      case 0x08: out += '\\b'; break;
      case 0x09: out += '\\t'; break;
      case 0x0a: out += '\\n'; break;
      case 0x0c: out += '\\f'; break;
      case 0x0d: out += '\\r'; break;
      case 0x22: out += '\\"'; break;
      case 0x5c: out += '\\\\'; break;
      default:
        if (cu < 0x20) {
          out += '\\u' + cu.toString(16).padStart(4, '0');
        } else {
          if (cu <= 0xffff) out += String.fromCharCode(cu);
          else {
            const n = cu - 0x10000;
            out += String.fromCharCode(0xd800 + (n >> 10), 0xdc00 + (n & 0x3ff));
          }
        }
    }
  }
  return out + '"';
}

/**
 * JCS 数字最小形式 = ECMAScript Number::toString（JCS RFC 8785 §3.2.2 直接采用
 * ECMA-262 算法）：-0 → "0"；|v|<1e21 整数 → 十进制整数；否则十进制科学记数法
 * （指数 e±XX 至少两位，如 1e-7 / 1e+308；JS 内建实现即该语义）。非有限数由调用方先行拒绝。
 */
export function jcsFormatNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error('jcs: non-finite number');
  if (Object.is(value, -0)) return '0';
  return value.toString();
}

/** 按 RFC 8785 §3.2.3 码元序（UTF-16 码元无符号整数逐位比较）比较属性名。 */
export function jcsCompareCodeUnits(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * 字符串的 UTF-8 编码；孤立代理按 surrogatepass 输出 3 字节（跨语言向量 J04 基线）。
 * 配对代理合成增补码点输出 4 字节。
 */
export function jcsEncodeStringUtf8(text: string): Uint8Array {
  const units: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const cu = text.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const cp = 0x10000 + ((cu - 0xd800) << 10) + (lo - 0xdc00);
        units.push(cp);
        i++;
        continue;
      }
    }
    units.push(cu);
  }
  const bytes: number[] = [];
  for (const cu of units) {
    if (cu < 0x80) bytes.push(cu);
    else if (cu < 0x800) bytes.push(0xc0 | (cu >> 6), 0x80 | (cu & 0x3f));
    else if (cu < 0x10000) bytes.push(0xe0 | (cu >> 12), 0x80 | ((cu >> 6) & 0x3f), 0x80 | (cu & 0x3f));
    else bytes.push(0xf0 | (cu >> 18), 0x80 | ((cu >> 12) & 0x3f), 0x80 | ((cu >> 6) & 0x3f), 0x80 | (cu & 0x3f));
  }
  return new Uint8Array(bytes);
}

export type JcsValue = null | boolean | number | string | JcsValue[] | { [key: string]: JcsValue };

function isJcsObject(value: JcsValue): value is { [key: string]: JcsValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function serializeValue(value: JcsValue, out: string[]): void {
  if (value === null) { out.push('null'); return; }
  switch (typeof value) {
    case 'boolean': out.push(value ? 'true' : 'false'); return;
    case 'number': out.push(jcsFormatNumber(value)); return;
    case 'string': out.push(jcsEncodeString(utf16Units(value))); return;
    case 'object':
      if (Array.isArray(value)) {
        out.push('[');
        for (let i = 0; i < value.length; i++) {
          if (i > 0) out.push(',');
          serializeValue(value[i], out);
        }
        out.push(']');
        return;
      }
      const keys = Object.keys(value);
      keys.sort((a, b) => jcsCompareCodeUnits(utf16Units(a), utf16Units(b)));
      out.push('{');
      for (let i = 0; i < keys.length; i++) {
        if (i > 0) out.push(',');
        out.push(jcsEncodeString(utf16Units(keys[i])), ':');
        serializeValue(value[keys[i]], out);
      }
      out.push('}');
      return;
    default:
      throw new Error('jcs: unsupported value type');
  }
}

function utf16Units(text: string): number[] {
  const units: number[] = new Array(text.length);
  for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
  return units;
}

/** JCS 规范字符串（JS 字符串形式；无空白、码元序、数字最小形式）。 */
export function jcsCanonicalize(value: JcsValue): string {
  const out: string[] = [];
  serializeValue(value, out);
  return out.join('');
}

/** JCS 规范 UTF-8 字节（RFC 8785 §3.2.4；孤立代理按向量基线输出）。 */
export function jcsCanonicalBytes(value: JcsValue): Uint8Array {
  return jcsEncodeStringUtf8(jcsCanonicalize(value));
}
