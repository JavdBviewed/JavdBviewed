/**
 * @file mediaStateDiagReadout.test.ts
 * @description 「这条为什么没算已看」的界面读数拼装：九环各自卡住时都要说清第几环、那一环叫什么、下一步做什么，
 * 并且界面文本里不许出现实现词，也不许出现任何凭据
 * @module apps/dashboard/pages/media
 *
 * 判定的事实全部取自现成内核（buildMediaStateDiag），这里只验拼装出来的人话：
 * r1 每一环卡住时，界面上那几句话都齐（问的是 / 结论 / 下一步 / 九环逐条 / 来历）；
 * r2 卡在不同环时文案确实不同（界面用例与变异都靠这一条）；
 * r3 界面文本里不出现 BANNED_DIAG_WORDS 的任何一个实现词；
 * r4 假凭据（密钥 / 口令 / 片名 / 带 api_key 的封面直链）一个字都不进界面文本。
 */
import { describe, expect, it } from 'vitest';
import { buildMediaStateDiag, type MediaStateDiagSnapshot } from '../../../../dashboard/mediaStateDiagEntry';
import { buildMediaStateDiagReadout } from './mediaStateDiagReadout';
import { BANNED_DIAG_WORDS, DIAG_RING_NAMES, DIAG_RING_NEXT_STEPS } from './mediaStateDiagWords';

const FAKE_URL = 'http://media.test.invalid:8096';
const FAKE_API_KEY = 'RO-FAKE-APIKEY-never-echo';
const FAKE_ACCESS_TOKEN = 'RO-FAKE-TOKEN-never-echo';
const FAKE_PASSWORD = 'RO-FAKE-PASSWORD-never-echo';
const FAKE_TITLE = 'RO-假片名-never-echo';

const server = (overrides: Record<string, unknown> = {}) => ({
  id: 'srv-1',
  type: 'emby',
  name: '家里那台',
  url: FAKE_URL,
  apiKey: FAKE_API_KEY,
  accessToken: FAKE_ACCESS_TOKEN,
  password: FAKE_PASSWORD,
  username: 'fake-user',
  enabled: true,
  ...overrides,
});

const indexEntry = (userData: Record<string, unknown> | null = null) => ({
  serverType: 'emby',
  serverName: '家里那台',
  serverUrl: FAKE_URL,
  itemId: 'item-1',
  itemName: FAKE_TITLE,
  path: `/mnt/media/${FAKE_TITLE}.mp4`,
  coverImageUrl: `${FAKE_URL}/Items/item-1/Images/Primary?api_key=${FAKE_API_KEY}`,
  updatedAt: 1_700_000_000_000,
  ...(userData ? { userData } : {}),
});

const PLAYED = { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 };
const HALF = { played: false, percent: 20, positionTicks: 20, runtimeTicks: 100, lastPlayedAt: 1_700_000_000_000 };

const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'rec-1',
  videoCode: 'ABC-123',
  title: FAKE_TITLE,
  status: 'viewed',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

function settingsWith(servers: unknown[], libraryEnabled = true) {
  return {
    emby: {
      enabled: true,
      recognitionEnabled: true,
      libraryEnabled,
      libraryStatus: { enabled: true },
      mediaServers: servers,
      syncIntervalMinutes: 60,
    },
    display: {},
    libraryMatchStatus: {},
  };
}

function snapshot(overrides: Partial<MediaStateDiagSnapshot> = {}): MediaStateDiagSnapshot {
  const servers = overrides.servers ?? [server()];
  return {
    settings: settingsWith(servers),
    servers,
    embyIndex: { updatedAt: 1_730_000_000_000, entries: { 'ABC-123': [indexEntry(PLAYED)] } },
    drive115State: null,
    localState: null,
    watchEvidence: { version: 2, titles: {} },
    records: [record()],
    recordsSource: 'fixture',
    nowMs: 1_730_600_000_000,
    ...overrides,
  } as unknown as MediaStateDiagSnapshot;
}

/** 每卡住一环的一份现场：环号 → 假读数。 */
const STOPPED_EACH_RING: ReadonlyArray<{ label: string; stoppedAtRing: number; snap: MediaStateDiagSnapshot }> = [
  { label: '第 1 环：媒体库同步关着', stoppedAtRing: 1, snap: snapshot({ settings: settingsWith([server()], false) }) },
  { label: '第 2 环：那台被停用', stoppedAtRing: 2, snap: snapshot({ servers: [server({ enabled: false })], settings: settingsWith([server({ enabled: false })]) }) },
  { label: '第 3 环：本机没有名单', stoppedAtRing: 3, snap: snapshot({ embyIndex: null }) },
  { label: '第 5 环：名单里没有这个番号', stoppedAtRing: 5, snap: snapshot({ embyIndex: { updatedAt: 1, entries: { 'OTHER-9': [indexEntry()] } as never } }) },
  { label: '第 6 环：进度没到线', stoppedAtRing: 6, snap: snapshot({ embyIndex: { updatedAt: 1, entries: { 'ABC-123': [indexEntry(HALF)] } as never }, records: [record({ status: 'browsed' })] }) },
  { label: '第 9 环：被手工固定成不算已看', stoppedAtRing: 9, snap: snapshot({ records: [record({ mediaStateOverrides: { realWatched: false } })] }) },
];

describe('这条为什么没算已看 · 界面读数拼装', () => {
  it('r0 通的那一条：结论说得出是哪枚牌子，九环逐条全过了', () => {
    const built = buildMediaStateDiagReadout(buildMediaStateDiag('ABC-123', snapshot()), 1_730_600_000_000);
    expect(built.text).toContain('问的是：ABC-123');
    expect(built.text).toContain('界面上应该显示「真实已看」');
    expect(built.text).toContain('九环逐条：1 过了 · 2 过了 · 3 过了 · 4 过了 · 5 过了 · 6 过了 · 7 过了 · 8 过了 · 9 过了');
  });

  it('r0b 番号库里压根没这条：说清查不到，不再报一个环号', () => {
    const built = buildMediaStateDiagReadout(buildMediaStateDiag('ABC-123', snapshot({ records: [] })));
    expect(built.text).toContain('查不到「ABC-123」');
    expect(built.text).toContain('牌子只挂在番号库记录上');
    expect(built.text).not.toMatch(/卡在第 \d+ 环/);
  });

  it.each(STOPPED_EACH_RING)('$label', ({ stoppedAtRing, snap }) => {
    const built = buildMediaStateDiagReadout(buildMediaStateDiag('ABC-123', snap), 1_730_600_000_000);
    // 五句话齐：问的是 / 时间 / 结论 / 下一步 / 九环逐条 / 来历
    expect(built.text).toContain('问的是：ABC-123');
    expect(built.text).toContain('读数的时间：');
    expect(built.text).toContain('下一步：');
    expect(built.text).toContain('九环逐条：');
    expect(built.text).toContain('没有发任何请求');
    // 卡住的那一环当场说得出环号与这一环叫什么
    expect(built.text).toContain(`第 ${stoppedAtRing} 环`);
    expect(built.headline).not.toBe('这次没读到结论');
    // 逐条里那一环标成没过
    const everyLine = built.text.split('\n').find((line) => line.startsWith('九环逐条：')) ?? '';
    expect(everyLine).toContain(`${stoppedAtRing} 没过`);
  });

  it('r2 卡在不同环时，界面文本确实不一样（不是同一句话套壳）', () => {
    const texts = STOPPED_EACH_RING.map(({ snap }) => buildMediaStateDiagReadout(buildMediaStateDiag('ABC-123', snap)).text);
    const distinct = new Set(texts);
    expect(distinct.size, '每一环卡住都得给出不同的话').toBe(texts.length);
  });

  it('r3 界面文本里不许出现实现词（九环逐个扫 + 总体扫）', () => {
    const samples = [
      ...STOPPED_EACH_RING.map(({ snap }) => snap),
      snapshot(),
      snapshot({ servers: [], settings: settingsWith([]) }),
    ];
    for (const snap of samples) {
      const built = buildMediaStateDiagReadout(buildMediaStateDiag('ABC-123', snap));
      for (const banned of BANNED_DIAG_WORDS) {
        expect(built.text, `界面文本里出现了实现词「${banned}」：\n${built.text}`).not.toContain(banned);
      }
      expect(built.leftoverWords).toEqual([]);
    }
  });

  it('r4 假凭据与片名一个字都不进界面文本', () => {
    const built = buildMediaStateDiagReadout(buildMediaStateDiag('ABC-123', snapshot()));
    for (const secret of [FAKE_API_KEY, FAKE_ACCESS_TOKEN, FAKE_PASSWORD, FAKE_TITLE, 'api_key=']) {
      expect(built.text, `界面文本泄漏了 ${secret}`).not.toContain(secret);
    }
    expect(built.text).not.toContain(FAKE_URL);
    // 地址只以机器名+端口出现时也只在内核读数里，界面文本连机器名都不需要
    expect(built.text).not.toContain('media.test.invalid');
  });

  it('r5 人话表与内核九环数量对齐（少一环或多一环都在这里红）', () => {
    const built = buildMediaStateDiagReadout(buildMediaStateDiag('ABC-123', snapshot()));
    const ringCount = (built.text.match(/九环逐条：(.+)/) ?? ['', ''])[1].split(' · ').length;
    expect(ringCount).toBe(9);
    expect(DIAG_RING_NAMES).toHaveLength(9);
    expect(DIAG_RING_NEXT_STEPS).toHaveLength(9);
    // 每一环都得有一句名字和一句下一步，不许留空
    for (const [index, name] of DIAG_RING_NAMES.entries()) {
      expect(name.trim(), `第 ${index + 1} 环少了人话名字`).not.toBe('');
      expect(DIAG_RING_NEXT_STEPS[index]?.trim(), `第 ${index + 1} 环少了下一步`).not.toBe('');
    }
  });

  it('r6 内核那句教人敲控制台的下一步不会原样搬上界面', () => {
    const built = buildMediaStateDiagReadout(buildMediaStateDiag(undefined, snapshot()));
    expect(built.text).not.toContain('window.');
    expect(built.text).not.toContain('__JAVDB_MEDIA_STATE_DIAG__');
  });
});
