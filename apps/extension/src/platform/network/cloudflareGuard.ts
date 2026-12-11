/**
 * @file cloudflareGuard.ts
 * @description 出站请求的 Cloudflare 挑战重试编排 —— 命中挑战时静默过验并原样重发一次
 * @module platform/network
 *
 * 只做编排：调用方提供「发一次请求并读出正文」的 attempt（含挑战判定），
 * 本模块决定要不要过验、要不要重发。没有挑战时不介入，行为与改造前逐字节一致。
 */

import { ensureCloudflarePassed } from './cloudflareAutoVerify';

/** 一次尝试的结果：值 + 该次响应是否为 CF 挑战 */
export interface CloudflareAttempt<T> {
  value: T;
  challenge: boolean;
}

/** 尝试上下文：retry=true 表示这是过验后的重发 */
export interface CloudflareAttemptContext {
  retry: boolean;
}

/** 可注入依赖（测试替换过验实现） */
export interface CloudflareGuardDeps {
  ensurePassed?: (url: string) => Promise<boolean>;
}

/** 过验编排选项 */
export interface CloudflareGuardOptions {
  url: string;
  /** false 表示该请求不过验（调用方显式关闭，如探测类请求不愿等 30s） */
  enabled?: boolean;
  deps?: CloudflareGuardDeps;
}

/** 过验编排结果 */
export interface CloudflareGuardOutcome<T> {
  value: T;
  /** 是否经静默过验后重发 */
  retried: boolean;
  /** 过验是否判定通过（retried=false 时为 false） */
  verified: boolean;
}

/**
 * 先发一次；若判定为挑战且过验成功，再原样重发一次（重发带 retry=true，供调用方补带 clearance cookie）。
 * 过验失败或重发后仍是挑战，都把最后一次的结果交给调用方，与改造前一致。
 */
export async function retryOnCloudflareChallenge<T>(
  attempt: (context: CloudflareAttemptContext) => Promise<CloudflareAttempt<T>>,
  options: CloudflareGuardOptions,
): Promise<CloudflareGuardOutcome<T>> {
  const first = await attempt({ retry: false });
  if (!first.challenge || options.enabled === false) {
    return { value: first.value, retried: false, verified: false };
  }

  const ensurePassed = options.deps?.ensurePassed ?? ensureCloudflarePassed;
  let passed = false;
  try {
    passed = await ensurePassed(options.url);
  } catch {
    passed = false;
  }
  if (!passed) {
    return { value: first.value, retried: false, verified: false };
  }

  const second = await attempt({ retry: true });
  return { value: second.value, retried: true, verified: true };
}