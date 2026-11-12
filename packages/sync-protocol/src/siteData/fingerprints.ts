/**
 * @file fingerprints.ts
 * @description 新域指纹原语（4a §1/母本§2.1）：
 *   - valueFingerprint = lowercaseHex(SHA256(JCS(["value",1,normalizedTypedValue])))，完整 256bit；
 *     服务端按已注册字段规则重算核对，不信客户端声明。
 *   - code 观察 proofFingerprint = lowercaseHex(SHA256(JCS(["identity-proof",1,sourceSlot,identityFacts])))；
 *     普通字段 signature 第二项为 null（非 code 字段 wire 不允许携带）。
 *   - evidenceFingerprint 同式对字段白名单内证据对象（不能散列任意 HTML/DOM 或凭据），
 *     具体证据对象形状随 M2 注册值集合落地；本模块先给数组头字面相同的编码入口。
 * @module @javdb/sync-protocol
 */

import { jcsCanonicalBytes, type JcsValue } from './jcs';
import { sha256Hex } from './sha256';

/** valueFingerprint：对 ["value",1,<normalizedTypedValue>] 的 JCS 规范字节取 SHA-256 小写 hex。 */
export function valueFingerprint(normalizedTypedValue: JcsValue): string {
  return sha256Hex(jcsCanonicalBytes(['value', 1, normalizedTypedValue]));
}

/**
 * code 观察 proofFingerprint：对 ["identity-proof",1,<sourceSlot>,<identityFacts>] 的
 * JCS 规范字节取 SHA-256 小写 hex。identityFacts 为 [[factId,factValue],...]，可为 []。
 */
export function proofFingerprint(sourceSlot: JcsValue, identityFacts: JcsValue): string {
  return sha256Hex(jcsCanonicalBytes(['identity-proof', 1, sourceSlot, identityFacts]));
}

/** 指纹字面形状校验：64 位小写 hex。 */
export function isFingerprintLiteral(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
