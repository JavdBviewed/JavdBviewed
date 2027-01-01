import { describe, expect, it } from 'vitest';
import {
  resolveEnabledDrive115LibraryRootCids,
  selectEnabledDrive115LibraryEntries,
  selectEnabledDrive115LibraryState,
} from './visibility';
import type { Drive115LibraryIndexState } from './types';

function entry(rootCid: string, key: string) {
  return {
    key,
    code: key.toUpperCase(),
    title: key,
    folderCid: `folder-${key}`,
    folderName: key,
    rootCid,
    videoFileId: `video-${key}`,
    pickCode: `pick-${key}`,
    fileName: `${key}.mp4`,
    fileSize: 1,
    updatedAt: 1,
  };
}

function state(): Drive115LibraryIndexState {
  return {
    version: 1,
    updatedAt: 100,
    entries: [entry('root-on', 'on-001'), entry('root-off', 'off-001')],
    stats: { roots: 2, foldersSeen: 2, indexed: 2, skipped: 0, unrecognized: 0, apiCalls: 2, truncatedFolders: 0 },
  };
}

describe('115 片库启用范围', () => {
  it('只取 115 已启用且根目录已启用的 cid', () => {
    const cids = resolveEnabledDrive115LibraryRootCids({
      drive115: {
        enabled: true,
        mediaLibraryRoots: [
          { cid: ' root-on ', enabled: true },
          { cid: 'root-off', enabled: false },
          { cid: 'root-default' },
          { cid: '' },
          null,
        ],
      },
    });

    expect([...cids]).toEqual(['root-on', 'root-default']);
  });

  it('115 总开关关闭或没有启用根目录时不返回任何可展示条目', () => {
    const raw = { entries: [entry('root-on', 'on-001')] };
    expect(selectEnabledDrive115LibraryEntries(raw.entries, { drive115: { enabled: false, mediaLibraryRoots: [{ cid: 'root-on', enabled: true }] } })).toEqual([]);
    expect(selectEnabledDrive115LibraryEntries(raw.entries, { drive115: { enabled: true, mediaLibraryRoots: [] } })).toEqual([]);
    expect(selectEnabledDrive115LibraryEntries(raw.entries, { drive115: { enabled: true, mediaLibraryRoots: [{ cid: 'root-on', enabled: false }] } })).toEqual([]);
    expect(selectEnabledDrive115LibraryState(state(), { drive115: { enabled: true, mediaLibraryRoots: [{ cid: 'root-off', enabled: false }] } })).toBeNull();
  });

  it('按启用根目录裁剪索引状态并原样保留元数据', () => {
    const selected = selectEnabledDrive115LibraryState(state(), {
      drive115: { enabled: true, mediaLibraryRoots: [{ cid: 'root-on', enabled: true }, { cid: 'root-off', enabled: false }] },
    });

    expect(selected?.entries.map((item) => item.key)).toEqual(['on-001']);
    expect(selected?.updatedAt).toBe(100);
    expect(selected?.stats).toEqual(state().stats);
  });
});
