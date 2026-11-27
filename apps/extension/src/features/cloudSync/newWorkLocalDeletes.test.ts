import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** newWorkLocalDeletes 自身行为（存储形态、上限、过期、撤销）。 */
const KEY = 'newwork_local_deletes_v1';

describe('newWorkLocalDeletes 本机删除墓碑', () => {
  let state: Record<string, unknown>;

  beforeEach(() => {
    vi.resetModules();
    state = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: (keys: any) => {
            const names = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const k of names) if (k in state) out[k] = structuredClone(state[k]);
            return Promise.resolve(out);
          },
          set: (items: Record<string, unknown>) => {
            Object.assign(state, structuredClone(items));
            return Promise.resolve();
          },
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mod = () => import('./newWorkLocalDeletes');

  it('记录后可查出，重复记录不产生多条', async () => {
    const m = await mod();
    await m.markNewWorkLocallyDeleted('a');
    await m.markNewWorkLocallyDeleted('a');
    await m.markNewWorkLocallyDeleted('b');
    expect(state[KEY]).toHaveLength(2);
    expect(await m.filterSuppressedNewWorkIds(['a', 'b', 'c'])).toEqual(new Set(['a', 'b']));
  });

  it('数字 id 与字符串 id 同一口径（存储层用 String）', async () => {
    const m = await mod();
    await m.markNewWorkLocallyDeleted(12345);
    expect((state[KEY] as Array<{ id: string }>)[0].id).toBe('12345');
    expect((await m.filterSuppressedNewWorkIds([12345])).has('12345')).toBe(true);
  });

  it('本地写回同一行即撤销墓碑', async () => {
    const m = await mod();
    await m.markNewWorkLocallyDeleted('a');
    await m.clearNewWorkLocalDeletes(['a', 'missing']);
    expect(await m.filterSuppressedNewWorkIds(['a'])).toEqual(new Set());
    expect((state[KEY] as Array<unknown>)).toHaveLength(0);
  });

  it('超过上限只保留最近 5000 条（不会无界增长）', async () => {
    const m = await mod();
    const now = Date.now();
    state[KEY] = Array.from({ length: 5000 }, (_, i) => ({ id: `id-${i}`, at: now - (5000 - i) * 1000 }));
    await m.markNewWorkLocallyDeleted('new-comer');
    const stats = await m.readNewWorkLocalDeleteStats();
    expect(stats.count).toBe(5000);
    // 最旧那条（id-0）已被挤出，新来的与次旧的仍在
    expect(await m.filterSuppressedNewWorkIds(['id-0'])).toEqual(new Set());
    expect((await m.filterSuppressedNewWorkIds(['id-1', 'new-comer'])).size).toBe(2);
  });

  it('超过 180 天的删除不再压制（避免永久黑洞）', async () => {
    const m = await mod();
    state[KEY] = [{ id: 'ancient', at: Date.now() - 200 * 24 * 60 * 60 * 1000 }];
    expect(await m.filterSuppressedNewWorkIds(['ancient'])).toEqual(new Set());
  });

  it('空 id 与坏数据不进墓碑', async () => {
    const m = await mod();
    await m.markNewWorkLocallyDeleted('');
    await m.markNewWorkLocallyDeleted(null);
    expect(state[KEY]).toBeUndefined();
    state[KEY] = [{ id: '', at: 1 }, { id: 'ok', at: Date.now() }, { at: 2 }, 'junk'];
    expect(await m.filterSuppressedNewWorkIds(['ok'])).toEqual(new Set(['ok']));
  });
});
