/**
 * @file gateSourceGuard.test.ts
 * @description 115 v2 源码级防漏：所有 fetch/nativeFetch 出口必须经账号级请求闸门（H-01/H-02/H-16）
 * @module features/drive115/v2
 *
 * 白名单：仅后台代理里的三个登录端点（authDeviceCode / get status / deviceCodeToToken）走 authNativeFetch。
 * 新增任何直连 115 的 fetch 调用点而不接闸门，本测试立即失败。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

function readSource(file: string): string {
  return readFileSync(join(here, file), 'utf8');
}

/** 去掉注释行，避免 JSDoc 里提到的 `fetch(...)` 文本造成误报 */
function codeOnly(source: string): string {
  return source
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('*/'));
    })
    .join('\n');
}

function countMatches(source: string, regex: RegExp): number {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  return (source.match(new RegExp(regex.source, flags)) || []).length;
}

/** 取某个字符串所在 handle* 函数体的切片（从所在 async function handle 到下一个 async function） */
function enclosingHandler(source: string, index: number): string {
  const start = source.lastIndexOf('async function handle', index);
  const nextFn = source.indexOf('\nasync function ', index + 1);
  const end = nextFn === -1 ? source.length : nextFn;
  return source.slice(start === -1 ? 0 : start, end);
}

const BARE_FETCH_CALL = /(?<![A-Za-z0-9_])fetch\s*\(/;
const NATIVE_FETCH_CALL = /(?<![A-Za-z0-9_])nativeFetch\s*\(/;
const AUTH_NATIVE_FETCH_CALL = /(?<![A-Za-z0-9_])authNativeFetch\s*\(/;
const GATED_DIRECT_FETCH_CALL = /(?<![A-Za-z0-9_])gatedDrive115Fetch\s*\(/;

describe('115 v2 请求闸门源码防漏（H-01/H-02/H-16）', () => {
  it('v2/index.ts 不再直接调用 fetch/nativeFetch，所有请求经 gatedDrive115Fetch', () => {
    const code = codeOnly(readSource('index.ts'));
    expect(BARE_FETCH_CALL.test(code)).toBe(false);
    // nativeFetch 只保留定义行：唯一调用点在 backgroundProxy 的闸门执行器内
    expect(countMatches(code, NATIVE_FETCH_CALL)).toBe(1);
    // 12 个数据方法各自经 gatedDrive115Fetch（+1 个定义）
    expect(countMatches(code, GATED_DIRECT_FETCH_CALL)).toBeGreaterThanOrEqual(13);
    expect(code).toContain('executeDrive115GatedRequest');
  });

  it('v2/backgroundProxy.ts 的 nativeFetch 只在闸门执行器与登录端点白名单内被调用', () => {
    const code = codeOnly(readSource('backgroundProxy.ts'));
    expect(BARE_FETCH_CALL.test(code)).toBe(false);
    // 定义行 + authNativeFetch 内一次；数据请求统一走 executeDrive115GatedRequest 的 fetchImpl
    expect(countMatches(code, NATIVE_FETCH_CALL)).toBe(2);
    // 登录三端点：authNativeFetch 定义 + 3 个调用点
    expect(countMatches(code, AUTH_NATIVE_FETCH_CALL)).toBe(4);
    expect(code).toContain('fetchImpl: nativeFetch');
    expect(code).toContain('input.fetchImpl(input.url, input.init)');
  });

  it('只有三个登录端点走不受数据桶约束的 authNativeFetch', () => {
    const source = readSource('backgroundProxy.ts');
    const whitelist = ['/open/authDeviceCode', '/get/status/', '/open/deviceCodeToToken'];
    for (const endpoint of whitelist) {
      const index = source.indexOf(endpoint);
      expect(index, endpoint).toBeGreaterThan(-1);
      const handler = enclosingHandler(source, index);
      expect(handler, endpoint).toContain('authNativeFetch(');
      expect(handler, endpoint).not.toContain('proxyGatedFetch(');
    }
  });

  it('所有 115 数据端点所在的 handle 都经 proxyGatedFetch（reserve/report）', () => {
    const source = readSource('backgroundProxy.ts');
    const endpoints = [
      '/open/offline/add_task_urls',
      '/open/ufile/files',
      '/open/offline/get_quota_info',
      '/open/rb/delete',
      '/open/video/play?pick_code=',
      '/open/offline/del_task',
      '/open/offline/clear_task',
    ];
    for (const endpoint of endpoints) {
      const index = source.indexOf(endpoint);
      expect(index, endpoint).toBeGreaterThan(-1);
      const handler = enclosingHandler(source, index);
      expect(handler, endpoint).toContain('proxyGatedFetch(');
    }
    // refreshToken 只在 handleRefreshToken 内以 auth-refresh 桶经 proxyGatedFetch
    const refreshIndex = source.indexOf('/open/refreshToken');
    expect(refreshIndex).toBeGreaterThan(-1);
    const refreshHandler = enclosingHandler(source, refreshIndex);
    expect(refreshHandler).toContain('proxyGatedFetch(');
    expect(refreshHandler).toContain("bucket: 'auth-refresh'");
  });

  it('v2 目录只有 pkce.ts 的三个登录端点保留裸 fetch（H-12 白名单），其余文件零绕过', () => {
    const files = readdirSync(here).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
    const offenders: string[] = [];
    for (const file of files) {
      if (file === 'index.ts' || file === 'backgroundProxy.ts') continue; // 上面用例已细查
      const code = codeOnly(readSource(file));
      const bare = countMatches(code, BARE_FETCH_CALL);
      const native = countMatches(code, NATIVE_FETCH_CALL);
      if (file === 'pkce.ts') {
        // 设备码 / 扫码状态 / 换 token 三个登录端点（H-12 例外）
        expect(bare, file).toBe(3);
        expect(native, file).toBe(0);
        expect(code).toContain('fetch(DRIVE115_AUTH_DEVICE_URL');
        expect(code).toContain('fetch(`${DRIVE115_QR_STATUS_URL}');
        expect(code).toContain('fetch(DRIVE115_TOKEN_URL');
      } else if (bare > 0 || native > 0) {
        offenders.push(`${file}: fetch=${bare} nativeFetch=${native}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
