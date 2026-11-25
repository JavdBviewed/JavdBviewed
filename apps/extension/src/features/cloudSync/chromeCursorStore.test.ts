import { beforeEach, describe, expect, it, vi } from 'vitest';

const CURSORS_KEY = 'cloud_sync_cursors_v1';

describe('chromeCursorStore 云端账号归属', () => {
  let storedValues: Record<string, unknown>;
  let mod: typeof import('./chromeCursorStore');
  let pendingMod: typeof import('./chromePendingStore');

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
    pendingMod = await import('./chromePendingStore');
  });

  it('未知归属时读写都是旧裸表形态（零行为变化）', async () => {
    await mod.writeCloudCursors({ video: 12, new_work: 5 });
    expect(storedValues[CURSORS_KEY]).toEqual({ video: 12, new_work: 5 });
    expect(await mod.readCloudCursors()).toEqual({ video: 12, new_work: 5 });
  });

  it('已知归属写入信封并在重读时带出', async () => {
    mod.setCloudCursorOwner('user-a');
    await mod.writeCloudCursors({ video: 7 });
    expect(storedValues[CURSORS_KEY]).toEqual({ __cv: 1, userId: 'user-a', cursors: { video: 7 } });
    expect(await mod.readCloudCursors()).toEqual({ video: 7 });
  });

  it('归属换成别的云端账号后旧游标按空处理（同地址换库不再饿死）', async () => {
    mod.setCloudCursorOwner('user-a');
    await mod.writeCloudCursors({ video: 7, new_work: 3 });
    expect(await pendingMod.hasSyncCursors()).toBe(true);

    mod.setCloudCursorOwner('user-b');
    expect(await mod.readCloudCursors()).toEqual({});
    expect(await pendingMod.hasSyncCursors()).toBe(false);

    // 新账号写一次后即完成接管，旧账号游标不再残留
    await mod.writeCloudCursors({ video: 1 });
    expect(storedValues[CURSORS_KEY]).toEqual({ __cv: 1, userId: 'user-b', cursors: { video: 1 } });
    expect(await pendingMod.hasSyncCursors()).toBe(true);
  });

  it('历史裸表被首个已知归属收编，不被判成空', async () => {
    storedValues[CURSORS_KEY] = { video: 40 };
    mod.setCloudCursorOwner('user-a');
    expect(await mod.readCloudCursors()).toEqual({ video: 40 });
    await mod.writeCloudCursors({ video: 41 });
    expect(storedValues[CURSORS_KEY]).toEqual({ __cv: 1, userId: 'user-a', cursors: { video: 41 } });
  });

  it('引擎侧 cursor store 与归属一致', async () => {
    mod.setCloudCursorOwner('user-a');
    const store = mod.createChromeCursorStore();
    await store.set({ storage_item: 9 });
    expect(await store.get()).toEqual({ storage_item: 9 });
    mod.setCloudCursorOwner('user-b');
    expect(await store.get()).toEqual({});
  });

  it('序列化时丢掉非数字游标值，脏表不会带进信封', async () => {
    expect(mod.serializeCloudCursors(
      { video: 3, bogus: 'x', nan: Number.NaN } as unknown as Record<string, number>,
      'user-a',
    )).toEqual({ __cv: 1, userId: 'user-a', cursors: { video: 3 } });
  });

  it('归属未知时写入沿用库里归属，不把信封降级成裸表', async () => {
    mod.setCloudCursorOwner('user-a');
    await mod.writeCloudCursors({ video: 1 });
    mod.setCloudCursorOwner(null);
    await mod.writeCloudCursors({ video: 5 });
    expect(storedValues[CURSORS_KEY]).toEqual({ __cv: 1, userId: 'user-a', cursors: { video: 5 } });
    // 归属未知期间读到的是库里账号的游标；换到 user-b 仍按空处理
    expect(await mod.readCloudCursors()).toEqual({ video: 5 });
    mod.setCloudCursorOwner('user-b');
    expect(await mod.readCloudCursors()).toEqual({});
  });

  it('降级残留的保留键 __cv 不当作游标（线上代码写回的扁平残形）', async () => {
    // 实测形态来源：容器装过带信封的版本后退回线上构件，线上代码不认识信封，
    // 把整个对象当游标表读、过滤掉非数字项再原样写回，库里就留下
    // { __cv: 1, video: 74, site_movie: 36 } 这种扁平残形（2026-11-25 真容器抓到）。
    storedValues[CURSORS_KEY] = { __cv: 1, video: 74, site_movie: 36 };
    expect(await mod.readCloudCursors()).toEqual({ video: 74, site_movie: 36 });
    // 只剩保留键时必须判成「无游标」，否则「游标归零并重拉」会被静默吃掉
    storedValues[CURSORS_KEY] = { __cv: 1 };
    expect(await mod.readCloudCursors()).toEqual({});
    expect(await pendingMod.hasSyncCursors()).toBe(false);
  });

  it('clearCloudSyncCursors 抹掉整键（含信封）', async () => {
    mod.setCloudCursorOwner('user-a');
    await mod.writeCloudCursors({ video: 2 });
    await mod.clearCloudSyncCursors();
    expect(CURSORS_KEY in storedValues).toBe(false);
    expect(await mod.readCloudCursors()).toEqual({});
  });
});
