import { describe, expect, it } from 'vitest';
import {
  SETTINGS_FIELD_STAMPS_KEY,
  latestSettingsFieldStamp,
  mergeSettingsFieldsForPull,
  readSettingsFieldStamps,
  stampLocalSettingsChange,
} from './settingsFieldSync';

function settingsWithWebdav(url: string, stamp?: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const value: Record<string, unknown> = {
    webdav: {
      url,
      activeConfigId: url.endsWith('/new') ? 'new' : 'old',
      configs: [{ id: url.endsWith('/new') ? 'new' : 'old', url }],
    },
    display: { theme: 'light' },
    ...extra,
  };
  if (stamp !== undefined) value[SETTINGS_FIELD_STAMPS_KEY] = { webdav: stamp };
  return value;
}

describe('stampLocalSettingsChange', () => {
  it('只给真正变化的顶层字段打时间戳，WebDAV 与其它字段同等处理', () => {
    const previous = { webdav: { url: 'https://old' }, display: { theme: 'light' } };
    const next = { webdav: { url: 'https://new' }, display: { theme: 'light' } };
    const stamped = stampLocalSettingsChange(previous, next, 1000) as Record<string, unknown>;
    expect(readSettingsFieldStamps(stamped)).toEqual({ webdav: 1000 });
    const displayStamped = stampLocalSettingsChange(
      stamped,
      { ...stamped, display: { theme: 'dark' } },
      2000,
    ) as Record<string, unknown>;
    expect(readSettingsFieldStamps(displayStamped)).toEqual({ webdav: 1000, display: 2000 });
    expect(latestSettingsFieldStamp(displayStamped)).toBe(2000);
  });

  it('基于旧快照的整包保存不会把存储里更晚的字段覆盖回去', () => {
    const stored = settingsWithWebdav('https://new', 2000, {
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 2000, display: 2000 },
    });
    const stalePageSnapshot = settingsWithWebdav('https://old', 1000, {
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000, display: 2000 },
    });
    const edited = {
      ...stalePageSnapshot,
      display: { theme: 'dark' },
    };
    const saved = stampLocalSettingsChange(stored, edited, 3000) as Record<string, unknown>;
    expect((saved.webdav as { url: string }).url).toBe('https://new');
    expect(saved.display).toEqual({ theme: 'dark' });
    expect(readSettingsFieldStamps(saved)).toEqual({ webdav: 2000, display: 3000 });
  });

  it('没有时间戳表的调用方照常写入，只给变化字段补时间戳', () => {
    const previous = { webdav: { url: 'https://old' }, display: { theme: 'light' } };
    const stamped = stampLocalSettingsChange(previous, { webdav: { url: 'https://new' }, display: { theme: 'light' } }, 500) as Record<string, unknown>;
    expect((stamped.webdav as { url: string }).url).toBe('https://new');
    expect(readSettingsFieldStamps(stamped)).toEqual({ webdav: 500 });
  });

  it('后台同步刷新 lastSync / knownDevices / client* 不会把 WebDAV 配置标成刚修改', () => {
    const previous = {
      webdav: {
        url: 'https://new',
        configs: [{ id: 'new', url: 'https://new', lastSync: null }],
        lastSync: null,
        clientLastSeenAt: 'old',
        knownDevices: [],
      },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const next = {
      webdav: {
        ...previous.webdav,
        configs: [{ id: 'new', url: 'https://new', lastSync: '2026-12-25T00:00:00.000Z' }],
        lastSync: '2026-12-25T00:00:00.000Z',
        clientLastSeenAt: 'new',
        knownDevices: [{ clientId: 'c1' }],
      },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const stamped = stampLocalSettingsChange(previous, next, 5000) as Record<string, unknown>;
    expect(readSettingsFieldStamps(stamped)).toEqual({ webdav: 1000 });
    expect((stamped.webdav as { lastSync: string }).lastSync).toBe('2026-12-25T00:00:00.000Z');
  });

  it('保存时被补齐的默认顶层字段不算用户编辑，不抢其他设备的同名修改', () => {
    const previous = {
      webdav: { url: 'https://new' },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const next = {
      webdav: { url: 'https://new' },
      display: { theme: 'light' },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const stamped = stampLocalSettingsChange(previous, next, 5000) as Record<string, unknown>;
    expect(readSettingsFieldStamps(stamped)).toEqual({ webdav: 1000 });
  });
});

describe('mergeSettingsFieldsForPull', () => {
  it('本机字段时间戳更新时保留本机 WebDAV，即使远端实体 updatedAt 更晚（另一台旧设备整包推送）', () => {
    const local = settingsWithWebdav('https://new', 2000);
    const remote = settingsWithWebdav('https://old', 1000);
    const result = mergeSettingsFieldsForPull(local, remote, false, 9000);
    expect((result.value as { webdav: { url: string } }).webdav.url).toBe('https://new');
    expect(result.localWinsKeys).toEqual(['webdav']);
  });

  it('远端字段时间戳更新时应用远端修改（多端正常同步）', () => {
    const local = settingsWithWebdav('https://new', 2000);
    const remote = settingsWithWebdav('https://old', 3000);
    const result = mergeSettingsFieldsForPull(local, remote, false, 9000);
    expect((result.value as { webdav: { url: string } }).webdav.url).toBe('https://old');
    expect(result.localWinsKeys).toEqual([]);
    expect(readSettingsFieldStamps(result.value)).toEqual({ webdav: 3000 });
  });

  it('远端缺少字段时间戳（旧客户端）时按实体 updatedAt 兜底', () => {
    const local = settingsWithWebdav('https://new', 2000);
    const staleLegacyRemote = settingsWithWebdav('https://old');
    expect(((mergeSettingsFieldsForPull(local, staleLegacyRemote, false, 1500).value) as { webdav: { url: string } }).webdav.url).toBe('https://new');
    expect(((mergeSettingsFieldsForPull(local, staleLegacyRemote, false, 4000).value) as { webdav: { url: string } }).webdav.url).toBe('https://old');
  });

  it('未推送标记存在时仍以本机顶层字段为准，并保留远端新增字段', () => {
    const local = settingsWithWebdav('https://new', 1000);
    const remote = settingsWithWebdav('https://old', 9000, { remoteOnly: { keep: true } });
    const result = mergeSettingsFieldsForPull(local, remote, true, 9000);
    const merged = result.value as Record<string, unknown>;
    expect((merged.webdav as { url: string }).url).toBe('https://new');
    expect(merged.remoteOnly).toEqual({ keep: true });
  });

  it('字段时间戳只比较非专用字段，emby/drive115/routes 不进时间表', () => {
    const stamped = stampLocalSettingsChange(
      { emby: { enabled: false }, display: { theme: 'light' } },
      { emby: { enabled: true }, display: { theme: 'dark' } },
      1000,
    ) as Record<string, unknown>;
    expect(readSettingsFieldStamps(stamped)).toEqual({ display: 1000 });
  });
});
