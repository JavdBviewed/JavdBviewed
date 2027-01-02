/**
 * @file localGateStore.ts
 * @description 115 账号级请求闸门的本地持久化：单个 chrome.storage.local 键内按 accountKey 存 accounts map；
 *              读写失败一律 fail-closed（返回可读错误，调用方不得放行未受保护的请求）
 * @module features/drive115/gate
 *
 * 多上下文注意：同一时刻可能有 dashboard 页面 / 多个 tab / 内容脚本 / 后台同时请求，
 * 状态只由后台单例（backgroundGateService）串行写入；页面侧只通过 runtime 消息访问。
 * 单元测试可注入 Drive115GateStorageArea（见 createInMemoryDrive115GateStorageArea）。
 */

import { STORAGE_KEYS } from '../../../utils/config';
import {
  isPlainObject,
  isValidDrive115AccountKey,
  normalizeDrive115GateState,
  type Drive115GateState,
} from './gateModel';

/** 存储键（唯一来源在 utils/config.ts） */
export const DRIVE115_GATE_STORAGE_KEY = STORAGE_KEYS.DRIVE115_ACCOUNT_GATE;
/** 存储结构版本：version 高于本实现时按读取失败处理（不覆盖未知格式） */
export const DRIVE115_GATE_STORAGE_VERSION = 1;

/** 可注入的 storage 区域（Promise 风格；chrome.storage.local 的轻量适配） */
export interface Drive115GateStorageArea {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export type Drive115GateStoreReadResult =
  | { ok: true; state: Drive115GateState | null }
  | { ok: false; error: string };

export type Drive115GateStoreWriteResult =
  | { ok: true }
  | { ok: false; error: string };

export type Drive115GateStoreListResult =
  | { ok: true; states: Drive115GateState[] }
  | { ok: false; error: string };

export interface Drive115GateStore {
  /** 读取单个账号状态；不存在返回 state:null；读取/格式失败返回 ok:false（fail-closed） */
  readAccount(accountKey: string): Promise<Drive115GateStoreReadResult>;
  /** 写入单个账号状态（保留同键下其它账号状态）；失败返回 ok:false */
  writeAccount(accountKey: string, state: Drive115GateState): Promise<Drive115GateStoreWriteResult>;
  /** 读取全部账号状态（Cloud 重新连接时的合并来源；任一账号损坏按失败处理） */
  readAllAccounts(): Promise<Drive115GateStoreListResult>;
}

interface Drive115GateStorageBlob {
  version: number;
  accounts: Record<string, unknown>;
  updatedAt: number;
}

function cloneStorageValue<T>(value: T): T {
  if (value === undefined) return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function describeStorageError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? '');
  return text || '未知错误';
}

function parseGateBlob(raw: unknown): { ok: true; blob: Drive115GateStorageBlob } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, blob: { version: DRIVE115_GATE_STORAGE_VERSION, accounts: {}, updatedAt: 0 } };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, error: '本地 115 请求闸门状态格式无效（不是对象）' };
  }
  const version = typeof raw.version === 'number' && Number.isFinite(raw.version) ? raw.version : DRIVE115_GATE_STORAGE_VERSION;
  if (version > DRIVE115_GATE_STORAGE_VERSION) {
    return { ok: false, error: '本地 115 请求闸门状态版本高于当前实现，已拒绝读取' };
  }
  if (raw.accounts === undefined || raw.accounts === null) {
    return { ok: false, error: '本地 115 请求闸门状态缺少账号表' };
  }
  if (!isPlainObject(raw.accounts)) {
    return { ok: false, error: '本地 115 请求闸门账号表格式无效' };
  }
  return {
    ok: true,
    blob: {
      version,
      accounts: raw.accounts,
      updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    },
  };
}

/**
 * chrome.storage.local 适配：用回调 API 并检查 chrome.runtime.lastError，
 * 任何权限/配额/上下文失效都变成 reject，由 store 转成可读错误（fail-closed）。
 */
function createChromeStorageArea(): Drive115GateStorageArea | null {
  if (typeof chrome === 'undefined') return null;
  const local = chrome.storage?.local;
  if (!local) return null;
  return {
    get(keys: string[]): Promise<Record<string, unknown>> {
      return new Promise((resolve, reject) => {
        try {
          local.get(keys, (items) => {
            const lastError = chrome.runtime?.lastError;
            if (lastError) {
              reject(new Error(lastError.message || 'chrome.storage.local.get 失败'));
              return;
            }
            resolve((items ?? {}) as Record<string, unknown>);
          });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    set(items: Record<string, unknown>): Promise<void> {
      return new Promise((resolve, reject) => {
        try {
          local.set(items, () => {
            const lastError = chrome.runtime?.lastError;
            if (lastError) {
              reject(new Error(lastError.message || 'chrome.storage.local.set 失败'));
              return;
            }
            resolve();
          });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
  };
}

/**
 * 内存 storage 区域（单测 / 非扩展环境兜底）。写入与读取都会做 JSON 克隆，
 * 模拟 chrome.storage 的序列化行为（undefined 字段会被丢弃）。
 */
export interface InMemoryDrive115GateStorageArea extends Drive115GateStorageArea {
  readStorage(): Record<string, unknown>;
  writeStorage(next: Record<string, unknown>): void;
}

export function createInMemoryDrive115GateStorageArea(
  initial: Record<string, unknown> = {},
): InMemoryDrive115GateStorageArea {
  let data: Record<string, unknown> = cloneStorageValue(initial);
  return {
    async get(keys: string[]): Promise<Record<string, unknown>> {
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(data, key)) out[key] = cloneStorageValue(data[key]);
      }
      return out;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      for (const [key, value] of Object.entries(items)) {
        data[key] = cloneStorageValue(value);
      }
    },
    readStorage(): Record<string, unknown> {
      return cloneStorageValue(data);
    },
    writeStorage(next: Record<string, unknown>): void {
      data = cloneStorageValue(next);
    },
  };
}

export interface LocalGateStoreOptions {
  /** 注入 storage（单测）；不传时使用 chrome.storage.local，取不到时退化为进程内内存区域 */
  storageArea?: Drive115GateStorageArea;
  /** 注入时钟（Unix 毫秒），仅用于 blob.updatedAt */
  now?: () => number;
}

/**
 * 创建本地闸门 store。
 * 注意：chrome.storage 读写报错时不会回退内存（避免绕过持久化），只会返回 ok:false；
 * 只有运行环境完全没有 chrome.storage（如 node 单测）时才用内存区域兜底，且仍受闸门状态约束。
 */
export function createLocalGateStore(options: LocalGateStoreOptions = {}): Drive115GateStore {
  const storageArea = options.storageArea ?? createChromeStorageArea() ?? createInMemoryDrive115GateStorageArea();
  const now = options.now ?? (() => Date.now());

  async function readRawBlob(): Promise<{ ok: true; blob: Drive115GateStorageBlob } | { ok: false; error: string }> {
    let raw: Record<string, unknown>;
    try {
      raw = await storageArea.get([DRIVE115_GATE_STORAGE_KEY]);
    } catch (error) {
      return { ok: false, error: `读取本地 115 请求闸门状态失败：${describeStorageError(error)}` };
    }
    return parseGateBlob(raw[DRIVE115_GATE_STORAGE_KEY]);
  }

  return {
    async readAccount(accountKey: string): Promise<Drive115GateStoreReadResult> {
      if (!isValidDrive115AccountKey(accountKey)) {
        return { ok: false, error: '无效的 115 账号标识，无法读取请求闸门状态' };
      }
      const blobResult = await readRawBlob();
      if (!blobResult.ok) return { ok: false, error: blobResult.error };
      const entry = blobResult.blob.accounts[accountKey];
      if (entry === undefined || entry === null) return { ok: true, state: null };
      const state = normalizeDrive115GateState(entry, accountKey);
      if (!state) {
        return { ok: false, error: `本地 115 请求闸门状态损坏（${accountKey}）` };
      }
      return { ok: true, state };
    },

    async writeAccount(accountKey: string, state: Drive115GateState): Promise<Drive115GateStoreWriteResult> {
      if (!isValidDrive115AccountKey(accountKey)) {
        return { ok: false, error: '无效的 115 账号标识，拒绝写入请求闸门状态' };
      }
      if (!isPlainObject(state) || state.accountKey !== accountKey) {
        return { ok: false, error: '写入的请求闸门状态与账号标识不一致' };
      }
      const blobResult = await readRawBlob();
      if (!blobResult.ok) return { ok: false, error: blobResult.error };
      const accounts: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(blobResult.blob.accounts)) {
        if (key === accountKey) continue;
        accounts[key] = value;
      }
      accounts[accountKey] = state;
      const nextBlob: Drive115GateStorageBlob = {
        version: DRIVE115_GATE_STORAGE_VERSION,
        accounts,
        updatedAt: now(),
      };
      try {
        await storageArea.set({ [DRIVE115_GATE_STORAGE_KEY]: nextBlob });
      } catch (error) {
        return { ok: false, error: `写入本地 115 请求闸门状态失败：${describeStorageError(error)}` };
      }
      return { ok: true };
    },

    async readAllAccounts(): Promise<Drive115GateStoreListResult> {
      const blobResult = await readRawBlob();
      if (!blobResult.ok) return { ok: false, error: blobResult.error };
      const states: Drive115GateState[] = [];
      for (const [accountKey, entry] of Object.entries(blobResult.blob.accounts)) {
        if (!isValidDrive115AccountKey(accountKey)) continue;
        const state = normalizeDrive115GateState(entry, accountKey);
        if (!state) {
          return { ok: false, error: `本地 115 请求闸门状态损坏（${accountKey}）` };
        }
        states.push(state);
      }
      return { ok: true, states };
    },
  };
}
