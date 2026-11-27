import { beforeEach, describe, expect, it, vi } from 'vitest';

const CURSORS_KEY = 'cloud_sync_cursors_v1';

describe('chromeCursorStore 只读对账读数', () => {
  let storedValues: Record<string, unknown>;
  let mod: typeof import('./chromeCursorStore');

  beforeEach(async () => {
    vi.resetModules();
    storedValues = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: (keys: string[], callback: (items: Record<string, unknown>) => void) => {
            const picked: Record<string, unknown> = {};
            for (const k of keys) if (k in storedValues) picked[k] = structuredClone(storedValues[k]);
            queueMicrotask(() => callback(picked));
          },
          set: (items: Record<string, unknown>, callback: () => void) => {
            queueMicrotask(() => {
              storedValues = { ...storedValues, ...structuredClone(items) };
              callback();
            });
          },
          remove: (keys: string[], callback: () => void) => {
            queueMicrotask(() => {
              for (const k of keys) delete storedValues[k];
              callback();
            });
          },
        },
      },
    });
    mod = await import('./chromeCursorStore');
    mod.setCloudCursorOwner(null);
  });

  it('库里没有游标键：absent 且内容为空', async () => {
    const readout = await mod.peekCloudCursorState();
    expect(readout).toEqual({
      shape: 'absent',
      ownerUserId: null,
      sessionUserId: null,
      ownerMatchesSession: null,
      cursors: {},
      hasStrayMarker: false,
    });
  });

  it('带归属戳的信封：形状、归属与游标内容一并读出', async () => {
    mod.setCloudCursorOwner('user-alpha');
    await mod.writeCloudCursors({ video: 74, new_work: 1301, site_movie: 36 });
    const readout = await mod.peekCloudCursorState();
    expect(readout.shape).toBe('envelope');
    expect(readout.ownerUserId).toBe('user-alpha');
    expect(readout.sessionUserId).toBe('user-alpha');
    expect(readout.ownerMatchesSession).toBe(true);
    expect(readout.cursors).toEqual({ video: 74, new_work: 1301, site_movie: 36 });
    expect(readout.hasStrayMarker).toBe(false);
  });

  it('旧裸表含降级残留标记：判为 flat 并标记残留，但不把标记当游标', async () => {
    // 2026-11-27 真容器实测形态：不认识信封的旧版本把整个对象当游标表写回
    storedValues[CURSORS_KEY] = { __cv: 1, video: 74, site_movie: 36 };
    const readout = await mod.peekCloudCursorState();
    expect(readout.shape).toBe('flat');
    expect(readout.hasStrayMarker).toBe(true);
    expect(readout.ownerUserId).toBeNull();
    expect(readout.cursors).toEqual({ video: 74, site_movie: 36 });
  });

  it('归属与当前账号不符：读数仍给出真实内容，只把不符这件事标出来', async () => {
    mod.setCloudCursorOwner('user-old-db');
    await mod.writeCloudCursors({ video: 10 });
    mod.setCloudCursorOwner('user-new-db');
    const readout = await mod.peekCloudCursorState();
    expect(readout.ownerUserId).toBe('user-old-db');
    expect(readout.ownerMatchesSession).toBe(false);
    // 面板要能看见库里到底存了什么，所以读数不清空；生效游标才按空处理
    expect(readout.cursors).toEqual({ video: 10 });
    expect(await mod.readCloudCursors()).toEqual({});
  });

  it('只读：读数不写库也不删键', async () => {
    mod.setCloudCursorOwner('user-alpha');
    await mod.writeCloudCursors({ video: 3 });
    const before = structuredClone(storedValues);
    await mod.peekCloudCursorState();
    await mod.peekCloudCursorState();
    expect(storedValues).toEqual(before);
  });
});
