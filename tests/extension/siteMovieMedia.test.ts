/** @file siteMovieMedia.test.ts @description 新站读取和已有媒体模型使用同一判定，失败不当空 @module tests/extension */
import { expect, it, vi } from 'vitest';
import { createSiteMovieMediaReader } from '../../apps/extension/src/features/workMetadata/siteMovieMedia';
import type { VideoRecord } from '../../apps/extension/src/types';
const record: VideoRecord = { id: 'old', videoCode: 'ABC-001', title: 'Fixture', status: 'viewed', createdAt: 1, updatedAt: 2 };
const entry = { serverType: 'local', serverName: 'Fixture library', relativePath: 'ABC-001.mp4', fileName: 'ABC-001.mp4', code: 'ABC-001', size: 1, mtime: 1, updatedAt: 1, producerId: 'device', sourceId: 'source', key: JSON.stringify(['device', 'source', 'ABC-001.mp4']) };
it('loads one local index snapshot for all exact records and never invents playback evidence', async () => {
  const load = vi.fn(async () => ({ localState: { version: 1, updatedAt: 1, entries: [entry] }, servers: [] }));
  const reader = createSiteMovieMediaReader(load);
  const records = [record, { ...record, id: 'other', videoCode: 'XYZ-002' }]; const before = structuredClone(records);
  expect(await reader(records)).toEqual(new Map([['old', { state: 'ready', inLibrary: true, realWatched: false }], ['other', { state: 'ready', inLibrary: false, realWatched: false }]]));
  expect(load).toHaveBeenCalledTimes(1); expect(records).toEqual(before);
});
it('honors independent explicit false/true pins including both-false results', async () => {
  const reader = createSiteMovieMediaReader(async () => ({ localState: { version: 1, updatedAt: 1, entries: [entry] }, servers: [] }));
  expect((await reader([{ ...record, mediaStateOverrides: { inLibrary: false, realWatched: true } }])).get('old')).toEqual({ state: 'ready', inLibrary: false, realWatched: true, pinned: { inLibrary: false, realWatched: true } });
  expect((await reader([{ ...record, mediaStateOverrides: { inLibrary: false, realWatched: false } }])).get('old')).toEqual({ state: 'ready', inLibrary: false, realWatched: false, pinned: { inLibrary: false, realWatched: false } });
});
it('accepts a real empty index without treating a manual viewed state as playback', async () => {
  const reader = createSiteMovieMediaReader(async () => ({ localState: { version: 1, updatedAt: 2, entries: [] }, servers: [] }));
  expect((await reader([record])).get('old')).toEqual({ state: 'ready', inLibrary: false, realWatched: false });
});
it.each([{ localState: {} }, { localState: { version: 1, entries: [] } }, { embyIndex: { entries: [] } }, { drive115State: { version: 1, entries: {} } }])('does not disguise malformed storage as zero hits: %o', async bad => {
  const reader = createSiteMovieMediaReader(async () => ({ ...bad, servers: [] }));
  await expect(reader([record])).rejects.toThrow('媒体索引无效');
});
it('propagates read failure and does not request storage for an empty target list', async () => {
  const load = vi.fn(async () => { throw new Error('synthetic storage failure'); }); const reader = createSiteMovieMediaReader(load);
  expect(await reader([])).toEqual(new Map()); expect(load).not.toHaveBeenCalled();
  await expect(reader([record])).rejects.toThrow('synthetic');
});
it('uses configured Emby/Jellyfin playback and 115 membership without returning source secrets', async () => {
  const entry = { serverType: 'jellyfin', serverName: 'Fixture', serverUrl: 'https://media.example', itemId: 'private-item', itemName: 'ABC-001', updatedAt: 1, userData: { played: true } };
  const load = vi.fn(async () => ({ embyIndex: { updatedAt: 1, entries: { 'ABC-001': [entry] } }, servers: [{ type: 'jellyfin', url: 'https://media.example', enabled: true, apiKey: 'synthetic-not-returned' }] }));
  const reader = createSiteMovieMediaReader(load);
  const result = (await reader([record])).get('old');
  expect(result).toEqual({ state: 'ready', inLibrary: true, realWatched: true });
  expect(JSON.stringify(result)).not.toContain('private-item'); expect(JSON.stringify(result)).not.toContain('synthetic-not-returned');
  load.mockResolvedValueOnce({ embyIndex: { updatedAt: 1, entries: { 'ABC-001': [entry] } }, servers: [] });
  expect((await reader([record])).get('old')).toEqual({ state: 'ready', inLibrary: false, realWatched: false });
  const drive = createSiteMovieMediaReader(async () => ({ servers: [], drive115State: { version: 1, updatedAt: 1, entries: [{ key: 'k', folderCid: 'folder', videoFileId: 'video', pickCode: 'secret-pick', code: 'ABC-001' }] } }));
  expect((await drive([record])).get('old')).toEqual({ state: 'ready', inLibrary: true, realWatched: false });
});
it('shares retained watch history after files disappear and keeps explicit manual cancellation', async () => {
  const reader = createSiteMovieMediaReader(async () => ({ servers: [], embyIndex: { entries: {}, updatedAt: 20 },
    watchEvidence: { 'ABC-001': { source: 'emby', watched: true, percent: 95, lastPlayedAt: 10 } },
  }));
  expect((await reader([record])).get('old')).toEqual({ state: 'ready', inLibrary: false, realWatched: true });
  expect((await reader([{ ...record, mediaStateOverrides: { realWatched: false } }])).get('old')).toEqual({ state: 'ready', inLibrary: false, realWatched: false, pinned: { realWatched: false } });
});
