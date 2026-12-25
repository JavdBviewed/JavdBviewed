import { describe, expect, it } from 'vitest';
import {
  SETTINGS_FIELD_STAMPS_KEY,
  latestSettingsFieldStamp,
  mergeSettingsFieldsForPull,
  readSettingsFieldStamps,
  stampLocalSettingsChange,
  stampLocalSettingsChangeDetailed,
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

  it('保存报告列出实际打戳字段与被挡下的旧快照字段', () => {
    const stored = settingsWithWebdav('https://new', 2000, {
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 2000, display: 2000 },
    });
    const stalePageSnapshot = settingsWithWebdav('https://old', 1000, {
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000, display: 2000 },
      display: { theme: 'dark' },
    });
    const { value, report } = stampLocalSettingsChangeDetailed(stored, stalePageSnapshot, 3000);
    expect((value as { webdav: { url: string } }).webdav.url).toBe('https://new');
    expect(readSettingsFieldStamps(value)).toEqual({ webdav: 2000, display: 3000 });
    expect(report).toEqual({ stampedKeys: ['display'], protectedStaleKeys: ['webdav'] });
  });

  it('给出默认值表时，备份恢复新增的非默认字段也会打戳，补默认值仍不算编辑', () => {
    const previous = { webdav: { url: 'https://new' }, [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 } };
    const restored: Record<string, unknown> = {
      webdav: { url: 'https://new' },
      display: { theme: 'light' },
      ai: { selectedModel: 'restored-non-default' },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const defaults = {
      webdav: { url: 'https://default' },
      display: { theme: 'light' },
      ai: { selectedModel: 'default-model' },
    };
    const { value, report } = stampLocalSettingsChangeDetailed(previous, restored, 5000, defaults);
    expect(readSettingsFieldStamps(value)).toEqual({ webdav: 1000, ai: 5000 });
    expect(report.stampedKeys).toEqual(['ai']);
  });

  it('只有后台记账变化时不产生任何字段时间戳', () => {
    const previous = {
      webdav: { url: 'https://new', lastSync: 'old' },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const next = {
      webdav: { url: 'https://new', lastSync: 'new' },
      knownDevices: [{ clientId: 'c1' }],
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const { report } = stampLocalSettingsChangeDetailed(previous, next, 5000, {});
    expect(report.stampedKeys).toEqual([]);
  });

  it('旧版本已存在的顶层节被新版默认子字段补齐时，不算用户编辑、不抢新时间戳', () => {
    const previous = {
      webdav: {
        enabled: true,
        url: 'https://kept.example/dav/',
        configs: [{ id: 'old', name: '旧备份端', url: 'https://kept.example/dav/' }],
      },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const defaults = {
      webdav: {
        enabled: false,
        autoSync: true,
        syncInterval: 30,
        retentionDays: 10,
        url: '',
        configs: [],
        clientId: '',
        deviceLabel: '',
      },
    };
    // getSettings 会把默认子字段补进来；configs 数组和用户值原样保留。
    const next = {
      webdav: {
        enabled: true,
        autoSync: true,
        syncInterval: 30,
        retentionDays: 10,
        url: 'https://kept.example/dav/',
        configs: [{ id: 'old', name: '旧备份端', url: 'https://kept.example/dav/' }],
        clientId: '',
        deviceLabel: '',
      },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const { report } = stampLocalSettingsChangeDetailed(previous, next, 5000, defaults);
    expect(report).toEqual({ stampedKeys: [], protectedStaleKeys: [] });
  });

  it('WebDAV 客户端身份自动补全（clientId/browserName/clientInstalledAt/deviceLabel）不把整节标成用户刚修改', () => {
    const previous = {
      webdav: {
        enabled: true,
        url: 'https://kept.example/dav/',
        configs: [{ id: 'old', name: '旧备份端', url: 'https://kept.example/dav/' }],
        activeConfigId: 'old',
      },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const next = {
      webdav: {
        ...previous.webdav,
        clientId: 'auto-generated-uuid',
        browserName: 'Chrome',
        clientInstalledAt: '2026-12-25T10:00:00.000Z',
        deviceLabel: 'Chrome',
      },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    const { report } = stampLocalSettingsChangeDetailed(previous, next, 5000, { webdav: {} });
    expect(report).toEqual({ stampedKeys: [], protectedStaleKeys: [] });
  });
});

describe('mergeSettingsFieldsForPull', () => {
  it('本机字段时间戳更新时保留本机 WebDAV，即使远端实体 updatedAt 更晚（另一台旧设备整包推送）', () => {
    const local = settingsWithWebdav('https://new', 2000);
    const remote = settingsWithWebdav('https://old', 1000);
    const result = mergeSettingsFieldsForPull(local, remote, false, 9000);
    expect((result.value as { webdav: { url: string } }).webdav.url).toBe('https://new');
    expect(result.localWinsKeys).toEqual(['webdav']);
    expect(result.remoteAppliedKeys).toEqual([]);
    expect(result.fieldDecisions).toEqual([
      { field: 'webdav', winner: 'local', reason: 'local-stamp-newer', localStamp: 2000, remoteStamp: 1000 },
    ]);
  });

  it('远端字段时间戳更新时应用远端修改（多端正常同步）', () => {
    const local = settingsWithWebdav('https://new', 2000);
    const remote = settingsWithWebdav('https://old', 3000);
    const result = mergeSettingsFieldsForPull(local, remote, false, 9000);
    expect((result.value as { webdav: { url: string } }).webdav.url).toBe('https://old');
    expect(result.localWinsKeys).toEqual([]);
    expect(result.remoteAppliedKeys).toEqual(['webdav']);
    expect(result.fieldDecisions).toEqual([
      { field: 'webdav', winner: 'remote', reason: 'remote-stamp-newer', localStamp: 2000, remoteStamp: 3000 },
    ]);
    expect(readSettingsFieldStamps(result.value)).toEqual({ webdav: 3000 });
  });

  it('远端缺少字段时间戳（旧客户端）时按实体 updatedAt 兜底', () => {
    const local = settingsWithWebdav('https://new', 2000);
    const staleLegacyRemote = settingsWithWebdav('https://old');
    expect(((mergeSettingsFieldsForPull(local, staleLegacyRemote, false, 1500).value) as { webdav: { url: string } }).webdav.url).toBe('https://new');
    expect(((mergeSettingsFieldsForPull(local, staleLegacyRemote, false, 4000).value) as { webdav: { url: string } }).webdav.url).toBe('https://old');
    const applied = mergeSettingsFieldsForPull(local, staleLegacyRemote, false, 4000);
    expect(applied.fieldDecisions).toEqual([
      { field: 'webdav', winner: 'remote', reason: 'remote-entity-time-newer', localStamp: 2000, remoteStamp: 0 },
    ]);
  });

  it('本机 pending 的旧戳字段遇到云端更晚的带戳修改：采用云端新值，不被 pending 标记硬保本机', () => {
    const local = settingsWithWebdav('https://new', 1000);
    const remote = settingsWithWebdav('https://old', 9000, { remoteOnly: { keep: true } });
    const result = mergeSettingsFieldsForPull(local, remote, true, 9000);
    const merged = result.value as Record<string, unknown>;
    expect((merged.webdav as { url: string }).url).toBe('https://old');
    expect(merged.remoteOnly).toEqual({ keep: true });
    expect(result.localWinsKeys).toEqual([]);
    expect(result.remoteAppliedKeys).toEqual(['remoteOnly', 'webdav']);
    expect(result.fieldDecisions).toEqual([
      { field: 'remoteOnly', winner: 'remote', reason: 'pending-local-new-remote-field', localStamp: 0, remoteStamp: 0 },
      { field: 'webdav', winner: 'remote', reason: 'remote-stamp-newer', localStamp: 1000, remoteStamp: 9000 },
    ]);
  });

  it('本机 pending 的带戳字段确实更新时保留本机，并照常吸收远端新增字段', () => {
    const local = settingsWithWebdav('https://new', 2000);
    const remote = settingsWithWebdav('https://old', 1000, { remoteOnly: { keep: true } });
    const result = mergeSettingsFieldsForPull(local, remote, true, 9000);
    const merged = result.value as Record<string, unknown>;
    expect((merged.webdav as { url: string }).url).toBe('https://new');
    expect(merged.remoteOnly).toEqual({ keep: true });
    expect(result.localWinsKeys).toEqual(['webdav']);
    expect(result.remoteAppliedKeys).toEqual(['remoteOnly']);
    expect(result.fieldDecisions).toEqual([
      { field: 'remoteOnly', winner: 'remote', reason: 'pending-local-new-remote-field', localStamp: 0, remoteStamp: 0 },
      { field: 'webdav', winner: 'local', reason: 'local-stamp-newer', localStamp: 2000, remoteStamp: 1000 },
    ]);
  });

  it('本机 pending 带戳字段遇到无戳旧整包时保留本机，不被实体 updatedAt 盖掉', () => {
    const local = settingsWithWebdav('https://new', 2000);
    const remote = settingsWithWebdav('https://old');
    const result = mergeSettingsFieldsForPull(local, remote, true, 9000);
    expect((result.value as { webdav: { url: string } }).webdav.url).toBe('https://new');
    expect(result.fieldDecisions).toEqual([
      { field: 'webdav', winner: 'local', reason: 'pending-local-stamp-over-unstamped-remote', localStamp: 2000, remoteStamp: 0 },
    ]);
  });

  it('两侧都无字段戳的旧数据仍按本机 pending 粗粒度保护', () => {
    const local = settingsWithWebdav('https://new');
    const remote = settingsWithWebdav('https://old');
    const result = mergeSettingsFieldsForPull(local, remote, true, 9000);
    expect((result.value as { webdav: { url: string } }).webdav.url).toBe('https://new');
    expect(result.localWinsKeys).toEqual(['webdav']);
    expect(result.fieldDecisions).toEqual([
      { field: 'webdav', winner: 'local', reason: 'pending-local', localStamp: 0, remoteStamp: 0 },
    ]);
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
