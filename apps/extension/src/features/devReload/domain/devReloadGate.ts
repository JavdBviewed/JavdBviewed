/**
 * @file devReloadGate.ts
 * @description 远程重载通道的纯判定：token 闸门 + 目标版本灰度
 * @module features/devReload/domain
 *
 * 这里不碰 chrome / window，只做两件事：
 * 1. 把任意来源的 payload 判成「合法重载请求」或「忽略」。畸形的可选字段不做静默降级——
 *    调用方明确写了 `targetVersion` 却被打回成「不挑版本」，会让人以为重载到的是指定包；
 * 2. 给定请求与当前运行版本，算出该 reload 还是该 skip。
 */

import type { DevReloadPlan, DevReloadRequest } from '../../../shared/protocols/devReload';
import { DEV_RELOAD_TARGET_VERSION_PATTERN } from '../../../shared/protocols/devReload';
import { normalizeSemanticVersion } from '../../../shared/utils/versionInfo';

/**
 * 定长比较 token。
 * 差值用「先比长度、再逐字符累加异或」的做法，避免逐字符提前返回带来的长度/前缀侧信道；
 * 这不是密码学强度的比较，只是不给顺手探测留太多可测的差异。
 */
export function tokensMatch(given: string, expected: string): boolean {
    if (typeof given !== 'string' || typeof expected !== 'string') return false;
    if (expected.length === 0) return false;
    if (given.length !== expected.length) return false;
    let diff = 0;
    for (let index = 0; index < expected.length; index += 1) {
        diff |= given.charCodeAt(index) ^ expected.charCodeAt(index);
    }
    return diff === 0;
}

/**
 * 把 payload 判成请求对象；不合法一律返回 null（调用方据此静默忽略）。
 *
 * 期望 token 为空时**恒返回 null**：正式构建里 `readDevReloadBuildConfig` 给出的就是空串，
 * 这条分支是「产物里即使误留了通道也打不开」的最后一道锁。
 */
export function readDevReloadRequest(raw: unknown, expectedToken: string): DevReloadRequest | null {
    if (!expectedToken || typeof expectedToken !== 'string') return null;
    if (!raw || typeof raw !== 'object') return null;
    const candidate = raw as { token?: unknown; targetVersion?: unknown; strict?: unknown };
    if (typeof candidate.token !== 'string' || !tokensMatch(candidate.token, expectedToken)) return null;

    const targetVersion = candidate.targetVersion;
    if (targetVersion !== undefined && targetVersion !== null && targetVersion !== '') {
        if (typeof targetVersion !== 'string') return null;
        if (!DEV_RELOAD_TARGET_VERSION_PATTERN.test(targetVersion)) return null;
        return { token: candidate.token, targetVersion, strict: candidate.strict === true };
    }
    return { token: candidate.token, strict: candidate.strict === true };
}

/**
 * 灰度判定。
 * - 没指定版本：直接重载（reason=no-target）；
 * - 指定且命中：重载（version-match）；
 * - 指定但没命中：严格模式 skip，非严格模式照旧重载（version-mismatch），
 *   两种情况都会把 runningVersion 回执出去——「我以为部署了新包」这类误会只有比出来才能拆穿。
 */
export function resolveDevReloadPlan(request: DevReloadRequest, runningVersion: string): DevReloadPlan {
    const running = normalizeSemanticVersion(runningVersion) || runningVersion || '';
    const target = request.targetVersion;
    if (!target) return { outcome: 'reload', reason: 'no-target', runningVersion: running };
    const normalizedTarget = normalizeSemanticVersion(target);
    const matched = normalizedTarget !== '' && normalizedTarget === running;
    if (matched) {
        return { outcome: 'reload', reason: 'version-match', runningVersion: running, targetVersion: target };
    }
    return {
        outcome: request.strict ? 'skip' : 'reload',
        reason: 'version-mismatch',
        runningVersion: running,
        targetVersion: target,
    };
}