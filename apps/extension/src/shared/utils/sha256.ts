/**
 * @file sha256.ts
 * @description 纯 TS 实现的 SHA-256 与 HMAC-SHA256：内容脚本与 jsdom 测试环境均无 crypto.subtle
 *   依赖保证，签名链路（评论解锁 API 的 V2 设备签名）只依赖本模块，测试可直接断言签名值。
 * @module shared/utils
 */

/** SHA-256 轮常量。 */
const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 初始哈希值。 */
const SHA256_INIT = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

/** 随机串字符表（nonce 用）。 */
const NONCE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function rotr(value: number, bits: number): number {
    return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

/** UTF-8 编码为字节数组。 */
export function utf8Bytes(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

/** 字节数组转小写十六进制串。 */
export function bytesToHex(bytes: Uint8Array): string {
    let hex = '';
    for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return hex;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

/** SHA-256 摘要（字节入、字节出）。 */
export function sha256Bytes(data: Uint8Array): Uint8Array {
    const bitLength = data.length * 8;
    const paddedLength = ((data.length + 9 + 63) >> 6) << 6;
    const padded = new Uint8Array(paddedLength);
    padded.set(data);
    padded[data.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
    view.setUint32(paddedLength - 4, bitLength >>> 0, false);
    const hash = new Uint32Array(SHA256_INIT);
    const words = new Uint32Array(64);
    for (let offset = 0; offset < paddedLength; offset += 64) {
        for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + i * 4, false);
        for (let i = 16; i < 64; i++) {
            const w15 = words[i - 15];
            const w2 = words[i - 2];
            const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
            const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
            words[i] = (words[i - 16] + s0 + words[i - 7] + s1) >>> 0;
        }
        let a = hash[0];
        let b = hash[1];
        let c = hash[2];
        let d = hash[3];
        let e = hash[4];
        let f = hash[5];
        let g = hash[6];
        let h = hash[7];
        for (let i = 0; i < 64; i++) {
            const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
            const ch = ((e & f) ^ (~e & g)) >>> 0;
            const temp1 = (h + S1 + ch + SHA256_K[i] + words[i]) >>> 0;
            const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
            const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
            const temp2 = (S0 + maj) >>> 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        hash[0] = (hash[0] + a) >>> 0;
        hash[1] = (hash[1] + b) >>> 0;
        hash[2] = (hash[2] + c) >>> 0;
        hash[3] = (hash[3] + d) >>> 0;
        hash[4] = (hash[4] + e) >>> 0;
        hash[5] = (hash[5] + f) >>> 0;
        hash[6] = (hash[6] + g) >>> 0;
        hash[7] = (hash[7] + h) >>> 0;
    }
    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) outView.setUint32(i * 4, hash[i], false);
    return out;
}

/** 字符串 SHA-256 十六进制摘要。 */
export function sha256Hex(text: string): string {
    return bytesToHex(sha256Bytes(utf8Bytes(text)));
}

/** HMAC-SHA256 十六进制摘要（密钥与消息均按 UTF-8 字节）。 */
export function hmacSha256Hex(secret: string, message: string): string {
    const key = utf8Bytes(secret);
    const innerPad = new Uint8Array(64);
    const outerPad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
        const b = i < key.length ? key[i] : 0;
        innerPad[i] = b ^ 0x36;
        outerPad[i] = b ^ 0x5c;
    }
    const inner = sha256Bytes(concatBytes(innerPad, utf8Bytes(message)));
    return bytesToHex(sha256Bytes(concatBytes(outerPad, inner)));
}

/** 生成 nonce：默认 24 位字母数字，优先 crypto.getRandomValues。 */
export function makeNonce(length = 24): string {
    let source: Uint32Array;
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        source = crypto.getRandomValues(new Uint32Array(length));
    } else {
        source = Uint32Array.from({ length }, () => Math.floor(Math.random() * 0x100000000));
    }
    let out = '';
    for (let i = 0; i < length; i++) out += NONCE_CHARS[source[i] % NONCE_CHARS.length];
    return out;
}