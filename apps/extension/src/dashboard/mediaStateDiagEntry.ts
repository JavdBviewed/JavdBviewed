/**
 * @file mediaStateDiagEntry.ts
 * @description 资料库状态回写取证入口：控制台一行问清「真实已看没写回番号库，断在哪一环」
 * @module dashboard
 *
 * **这是只读入口，可以直接用**：只读本机的名单、设置与记录，不写存储、不发请求、不排定时器。
 *
 * 界面是主入口，控制台是兜底：这一套读数现在画在媒体库页的「这条为什么没算已看」上
 * （apps/dashboard/pages/media/MediaStateDiagPanel.tsx，判定仍从这里取，不另写一份）；
 * 下面这个 window 入口保留不动——现有用例与人工实勘都钉在它上面，删了会伤现有验证。
 *
 * 用法（控制面板 dashboard 的开发者控制台）：
 *   1. `await window.__JAVDB_MEDIA_STATE_DIAG__()` —— 只读问一遍总体；
 *   2. 问某一条：`await window.__JAVDB_MEDIA_STATE_DIAG__('START-637')`（给番号库记录 id 也一样能用）；
 *   3. 要交给我们：`copy(JSON.stringify(await window.__JAVDB_MEDIA_STATE_DIAG__('START-637'), null, 2))`。
 *
 * 这个入口**只读**：只读已经落到本机的那份资料库名单与设置（chrome.storage.local + 内存里的设置与记录），
 * 一个字节都不写、不发任何新的网络请求、不排任何定时器、不改任何记录、不碰别的标签页。
 *
 * 输出里**没有任何凭据**：apiKey / accessToken / 密码 / cookie / 带凭据的完整地址一律不回显——
 * 地址只给 host:port（路径、查询串、用户名密码都丢掉），封面直链（带 api_key）整字段不进返回值，
 * 片名与文件路径也不回显，只给番号与计数。这是构造上就取不到：每个字段都是逐个挑出来的，
 * 最后还过一道 scrub 兜底，不是事后打补丁。
 *
 * 为什么要它：这条判定链有九环（功能开关 → 有哪些服务器算数 → 本机名单有没有东西 →
 * 这条能不能变成一个番号 → 在名单里对上了没有 → 对上的条目算不算已看 → 持久播放证据与取消已看 →
 * 候选顺序有没有遮蔽 → 人工钉住与界面消费），每一环失败时界面上都不说话，只能一遍遍猜。
 * 把九环的读数一次摆出来，断在哪环当场就能看见。
 *
 * 形状照 profileDiagEntry：纯函数内核（喂假数据即可单测）+ 薄采集层（动态 import，
 * 不给 dashboard 入口加静态依赖）+ window 挂载（幂等）。
 * 挂载本身也由 dashboard 入口动态装载后调用（这内核要复用整条判定链，静态引会把那棵子树拉进入口闭包），
 * 所以页面加载后晚几个微任务才出现，控制台里用到时一定已经在。
 */
import { getConfiguredServerKeys, isEntryOnConfiguredServer } from '../features/embyLibrary/domain/configuredMatches';
import {
  getEntryServerIndexKey,
  isLibraryFeatureEnabled,
} from '../features/embyLibrary/domain/indexReconcile';
import {
  findLibraryMatches,
  normalizeVideoCode,
  videoCodeLookupKeys,
} from '../features/embyLibrary/domain/libraryIndex';
import {
  displayServerUrl,
  serverKeyOf,
  serverUrlKey,
} from '../features/embyLibrary/domain/serverIdentity';
import { isSyncEligibleServer } from '../features/embyLibrary/domain/serverEligibility';
import { computeWatchState, DEFAULT_WATCHED_PERCENT_THRESHOLD } from '../features/embyLibrary/domain/watchState';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry, EmbyWatchUserData } from '../features/embyLibrary/types';
import type { Drive115LibraryIndexState } from '../features/drive115/mediaLibrary/types';
import { buildLocalMediaCodeSet, hasLocalMediaHit, parseLocalMediaLibraryIndex, type LocalMediaLibraryIndex } from '../features/localMediaLibrary';
import {
  buildMediaStateHitMap,
  computeEmbyHidingHit,
  getMediaStateRecordKey,
  hasDrive115Hit,
  normalizeMediaStateOverrides,
  type MediaStateHit,
} from '../features/media/mediaStateModel';
import { hasCatalogPresence, matchesWatchedCode, projectWatchedKeys } from '../features/media/watchProjection';
import {
  evidenceFromDeletionHistory,
  hasWatchedEvidence,
  mergeWatchEvidenceStates,
  normalizeWatchEvidence,
} from '../features/media/watchHistory';
import { DEFAULT_SETTINGS, isEmbyLibraryEnabled, STORAGE_KEYS } from '../utils/config';
import type { VideoRecord } from '../types';
import { resolveMediaStateChip } from './tabs/records/recordsStatusDictionary';

// ---------------------------------------------------------------------------
// 返回结构
// ---------------------------------------------------------------------------

/** 一条媒体相关开关的读数：当前值、默认值、关着会导致什么。 */
export type MediaStateDiagSwitch = {
  /** 设置里的取值路径（如 emby.libraryEnabled）。 */
  path: string;
  /** 当前值：布尔原样给；缺字段给 'missing'；非布尔脏值给 'invalid:类型'。 */
  current: unknown;
  /** 出厂默认值（取自 DEFAULT_SETTINGS，没有该字段给 null）。 */
  defaultValue: unknown;
  /** 这条管什么（大白话）。 */
  affects: string;
  /** 关着会导致什么。 */
  whenOff: string;
  /** 番号库那两枚牌子是否看这条开关（全 false：牌子只看名单与服务器）。 */
  gatesRecordsChip: boolean;
  /** 界面消费这条判定的位置。 */
  consumer: '资料库同步' | '站点列表徽章' | '站点列表隐藏';
};

/** 一台媒体服务器的安全读数（不含任何凭据，地址只留 host:port）。 */
export type MediaStateDiagServer = {
  /** 用户起的显示名。 */
  displayName: string;
  /** emby / jellyfin，原样给出（脏值也能看出来）。 */
  type: string;
  /** 地址里只留 host:port；解析不出来给空串并标 urlUnreadable。 */
  hostPort: string;
  /** 地址读不出来（不是合法 URL）。 */
  urlUnreadable: boolean;
  /** 地址是否带路径（路径不回显，只说有没有——挂了反向代理前缀最常见的错法）。 */
  hasPath: boolean;
  /** 这台的原样写法与「小写归一写法」不同：只要名单里的条目是另一种大小写存的，判定链就认不出来。 */
  urlCaseDiffers: boolean;
  /** 是否启用（判定链口径：未显式 enabled:false 即算启用）。 */
  enabled: boolean;
  /** 是否有可用凭据（密钥 / 登录令牌 / 账号+密码 任一）。 */
  hasCredential: boolean;
  /** 判定链用来认这台服务器的键（URL 部分已换成 host:port，原键不外泄）。 */
  hitKey: string;
  /** 是否被 findConfiguredLibraryMatches 认得。 */
  recognizedByMatcher: boolean;
  /** 这台有没有真的贡献命中：名单里有没有条目正好落在它这个键上。 */
  contributesMatches: boolean;
  /** 本机名单里属于这台的条数（按大小写归一后的键回收）。 */
  entriesInIndex: number;
  /** 本机名单里落在同一台机器（host:port 相同）上的条数，不管路径写法。 */
  entriesOnSameHost: number;
  /** 本机名单里属于这台、且判定链也认得的条数。 */
  entriesMatched: number;
  /** 名单里有同一台机器的条目、判定链却一条都不认：地址写法对不上的强信号。 */
  keyCaseDiffers: boolean;
  /** 只差大小写就会对不上（条目与设置的 host:port 相同、归一键也相同，只是原样写法不同）。 */
  caseOnlyMismatch: boolean;
  /** 条目记在另一个路径上（反向代理前缀这类）：这台改了路径，旧条目全落空。 */
  pathMismatch: boolean;
  /** 这台为什么不算进去（没问题时为空串）。 */
  excludedBecause: string;
};

/** 一个来源的条数与新鲜度。 */
export type MediaStateDiagIndexSource = {
  source: 'emby' | 'drive115' | 'localMedia' | 'watchEvidence';
  /** 本机有没有这份东西。 */
  present: boolean;
  /** 最后同步/写入时间（Unix 毫秒）；没有给 null。 */
  lastSyncAt: number | null;
  /** 距现在多久（毫秒）。 */
  ageMs: number | null;
  /** 条目条数。 */
  entryCount: number;
  /** 不同番号键个数。 */
  codeCount: number;
  /** 带播放状态的条数。 */
  withPlaybackCount: number;
  /** 判为已看（watchState==='watched'）的条数。 */
  watchedCount: number;
  /** 被判定链认得的条数（只有 Emby/JF 名单有这层闸，其余 null）。 */
  recognizedCount: number | null;
  /** 番号归一后为空的条数。 */
  emptyCodeCount: number;
  /** 存下来的番号键不是归一形态（按归一键去查永远落空）的条数。 */
  notCanonicalCodeCount: number;
  /** 疑似被截断的条数（口径见 codeIssueDefinitions）。 */
  truncatedCodeCount: number;
  /** 最多 3 个样例番号（只给番号字符串，不给片名）。 */
  sampleCodes: string[];
  /** 这一段的计数是按什么口径数的（有些来源压根不带播放状态，避免被读成"全是 0 = 坏了"）。 */
  countingNote: string;
};

/** 逐环结论里的一条。 */
export type MediaStateDiagRing = {
  /** 环号（从 1 起，用来拼「第 N 环没过」）。 */
  ring: number;
  /** 环名。 */
  name: string;
  /** 这一环过了没有。 */
  passed: boolean;
  /** 一句大白话：这一环看到了什么。 */
  finding: string;
};

/** 命中条目的逐条读数。 */
export type MediaStateDiagEntryReading = {
  /** 来源（emby / jellyfin）。 */
  source: string;
  /** 属于哪台（type:host:port，不含凭据）。 */
  serverKey: string;
  /** 这条的播放摘要；played / percent / completionTime（本机字段名是 lastPlayedAt）。 */
  userData: { played: boolean | null; percent: number | null; completionTime: number | null } | null;
  /** computeWatchState 的结果。 */
  watchState: string;
  /** 为什么是这个结果（一句大白话）。 */
  because: string;
};

/** 一条候选键的归一结果。 */
export type MediaStateDiagCandidate = {
  /** 从哪儿取的：番号优先，记录 id 兜底。 */
  from: 'videoCode' | 'id';
  /** 原始值（trim 后）。 */
  raw: string;
  /** 归一后的候选键；归一不出来给 null。 */
  normalized: string | null;
  /** 这一候选单独判出来的两维（照抄判定链的算法）。 */
  hit: { inLibrary: boolean; realWatched: boolean };
  /** 名单里存了这个键的条数（还没过服务器那道闸）。 */
  indexEntries: number;
  /** 其中落在算数服务器上的条数。 */
  configuredEntries: number;
  /** 这一候选是否就是判定链实际采用的那条（首个有命中的候选）。 */
  used: boolean;
};

/** 给定 input 时的逐环结论。 */
export type MediaStateDiagJoin = {
  /** 用户给的原样输入。 */
  requested: string;
  /** 找到对应的番号库记录没有。 */
  recordFound: boolean;
  /** 靠什么找到的。 */
  resolvedBy: 'recordId' | 'videoCode' | 'codeOnly';
  /** 查不到时说清是怎么个查不到（绝不静默给空对象）。 */
  note: string;
  /** 记录身份（只给 id 与番号，不给片名）。 */
  record: { id: string; videoCode: string; recordKey: string } | null;
  /** 候选键与各自结论。 */
  candidates: MediaStateDiagCandidate[];
  /** 九环逐条结论。 */
  rings: MediaStateDiagRing[];
  /** 第几环没过（null = 全过）。 */
  stoppedAtRing: number | null;
  /** 命中了哪几台的哪几条。 */
  matches: MediaStateDiagEntryReading[];
  /** 持久播放证据与取消已看这一环的读数。 */
  evidence: {
    /** 去查持久证据用的键（大写）。 */
    keysChecked: string[];
    /** 合并后的已看清单里命中了哪些键。 */
    watchedKeysHit: string[];
    /** 这条的取消已看时刻（Unix 毫秒）；没有给 null。 */
    revokedAt: number | null;
    /** 这条持久证据记录的播放时刻；没有给 null（0 会让取消一直生效）。 */
    lastPlayedAt: number | null;
    /** 取消是否正好把这条已看证据挡掉了。 */
    blockedByRevocation: boolean;
    /** 一句大白话结论。 */
    finding: string;
  };
  /** 最终两维与钉住。 */
  final: { inLibrary: boolean; realWatched: boolean; pinned: { inLibrary?: boolean; realWatched?: boolean } | null };
  /** 界面侧：现在应该看到哪枚牌子。 */
  display: {
    /** 牌子文案（如「真实已看」）；没牌子给空串。 */
    chip: string;
    /** 牌子来源说明（钉住还是资料库判定）。 */
    hint: string;
    /** 一句结论：显示什么，或因为第几环没过什么都不显示。 */
    showsAs: string;
  };
};

export type MediaStateDiagMissReason =
  | 'codeUnnormalizable'
  | 'codeNotInRecords'
  | 'serverNotEnabled'
  | 'watchStateNotWatched'
  | 'pinnedOff';

/** 一条「名单里有、番号库这边却没命中」的样本。 */
export type MediaStateDiagMiss = {
  /** 名单里存着的番号键。 */
  code: string;
  /** 归一后的番号（真正拿去比对的值）。 */
  normalizedCode: string | null;
  /** 失败分类。 */
  reason: MediaStateDiagMissReason;
  /** 这一类的中文说明。 */
  reasonLabel: string;
  /** 判定依据：看到什么才这么分的。 */
  detail: string;
  /** 涉及的服务器（type:host:port，可空）。 */
  serverKey: string;
  /** 涉及条目的播放态（可空）。 */
  watchState: string;
};

/** 一句结论 + 建议动作。 */
export type MediaStateDiagVerdict = {
  /** 一句结论（大白话，不出现内部词）。 */
  reading: string;
  /** 建议动作（先做哪一步）。 */
  action: string;
  /** 主要失败模式（全量分类里最多那一类）。 */
  dominantReason: MediaStateDiagMissReason | 'none';
};

export type MediaStateDiagResult = {
  /** 本次读数时间（Unix 毫秒）。 */
  checkedAt: number;
  /** 输入回显与识别结果。 */
  input: { given: string; kind: 'overall' | 'code' | 'recordId' | 'unknown' };
  settings: {
    switches: MediaStateDiagSwitch[];
    servers: MediaStateDiagServer[];
    /** 判定链认得的服务器台数。 */
    recognizedServerCount: number;
    /** 一句大白话：哪个开关关着导致整条不判。 */
    finding: string;
  };
  index: {
    sources: MediaStateDiagIndexSource[];
    /** 三个番号问题各自的判定口径（免得两边理解不一致）。 */
    codeIssueDefinitions: { emptyCode: string; notCanonical: string; truncated: string };
    finding: string;
  };
  /** 省略 input 时为 null。 */
  join: MediaStateDiagJoin | null;
  sampleMisses: {
    /** 各类失败的全量条数（不只样本那 10 条）。 */
    totals: Record<MediaStateDiagMissReason, number>;
    /** 最多 10 条样本。 */
    items: MediaStateDiagMiss[];
    finding: string;
  };
  verdict: MediaStateDiagVerdict;
  /** 关键读数原样（条数、时间戳、键名）；不含凭据，不含片名列表。 */
  raw: Record<string, unknown>;
  /** 这一行拿不到的东西，直说。 */
  limits: string[];
};

// ---------------------------------------------------------------------------
// 采集层可注入的读数（单测喂假数据）
// ---------------------------------------------------------------------------

export type MediaStateDiagSnapshot = {
  /** 设置（已合并默认值那份）。 */
  settings: Record<string, unknown> | null;
  /** 设置里的媒体服务器列表原样（判定链吃的就是这份）。 */
  servers: unknown;
  /** 本机已同步的 Emby/JF 名单。 */
  embyIndex: EmbyLibraryIndex | null;
  /** 115 网盘索引状态。 */
  drive115State: Drive115LibraryIndexState | null;
  /** Cloud 本地文件索引。 */
  localState: LocalMediaLibraryIndex | null;
  /** 已合并删除历史的持久播放证据。 */
  watchEvidence: unknown;
  /** 番号库记录（牌子就挂在这份记录上）。 */
  records: VideoRecord[];
  /** 记录是从哪儿读到的（state / storage / empty）。 */
  recordsSource: string;
  /** 现在（Unix 毫秒）。 */
  nowMs: number;
};

export type MediaStateDiagDeps = {
  now?: () => number;
  readSettings?: () => Promise<Record<string, unknown> | null>;
  readStorage?: (keys: string[]) => Promise<Record<string, unknown>>;
  readRecords?: () => Promise<{ records: VideoRecord[]; source: string }>;
};

/** 内核共用的中间读数。 */
type MediaStateDiagContext = {
  snapshot: MediaStateDiagSnapshot;
  servers: MediaStateDiagServer[];
  configuredKeys: Set<string>;
  sources: MediaStateDiagIndexSource[];
  hitMap: Map<string, MediaStateHit>;
  watchedKeys: Set<string>;
  localCodes: ReadonlySet<string>;
  recordCodes: Map<string, VideoRecord[]>;
};

// ---------------------------------------------------------------------------
// 脱敏
// ---------------------------------------------------------------------------

/** 凭据类键名（大小写/下划线不敏感）：scrub 命中即整键丢弃。 */
const SECRET_KEY_PATTERN = /(api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|token|cookie|password|passwd|secret|authorization|credential|session[-_]?id)$/i;

/**
 * 文本里出现的地址一律压成 scheme://host:port：路径、查询串、锚点、用户名密码全部丢掉。
 * 顺带把裸露在 URL 之外的 api_key= 这类参数也打上码（错误文本里常见）。
 */
function redactUrlInText(value: string): string {
  return value
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s"'`<>]+)/giu, (_all, scheme: string, rest: string) => {
      const authority = rest.split(/[/?#]/u)[0] ?? '';
      return `${scheme}${authority.replace(/^[^@]*@/u, '')}`;
    })
    .replace(/([?&](?:api[-_]?key|access[-_]?token|token|auth)=)[^&\s"']+/giu, '$1*');
}

/** 地址 → host:port（路径、查询串、用户名密码一律丢掉）。 */
function urlAuthority(raw: string): { hostPort: string; hasPath: boolean; unreadable: boolean } {
  const text = String(raw || '').trim();
  if (!text) return { hostPort: '', hasPath: false, unreadable: false };
  try {
    const url = new URL(/^https?:\/\//iu.test(text) ? text : `http://${text}`);
    const host = url.hostname.replace(/^\[|\]$/gu, '');
    const port = url.port ? `:${url.port}` : '';
    return {
      hostPort: `${host}${port}`,
      hasPath: url.pathname.replace(/\/+/gu, '') !== '',
      unreadable: false,
    };
  } catch {
    return { hostPort: '', hasPath: false, unreadable: true };
  }
}

/** 递归兜底脱敏：丢凭据键、抹地址查询串（正常路径下字段都是逐个挑出来的，这里只是第二道闸）。 */
function scrub<T>(value: T, depth = 0): T {
  if (depth > 6) return '…' as unknown as T;
  if (typeof value === 'string') return redactUrlInText(value) as unknown as T;
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(key)) continue;
      out[key] = scrub(item, depth + 1);
    }
    return out as unknown as T;
  }
  return value;
}

/** 判定链的服务器键，压成 `type:host:port`（原键里的路径与凭据不外泄）。 */
function safeServerKey(serverType: string, serverUrl: string): string {
  return `${serverType}:${urlAuthority(serverUrl).hostPort || '地址读不出'}`;
}

/** 地址写法对不上的具体是哪一种（大白话；技术区分看 servers 里那三个布尔位）。 */
function mismatchKind(server: MediaStateDiagServer): string {
  if (server.pathMismatch) return '地址里的路径前缀不一样（比如多了 /emby 这种）';
  if (server.caseOnlyMismatch) return '地址只有大小写不一样';
  if (server.keyCaseDiffers) return '地址写法不一样（端口或主机名换了写法）';
  return '';
}

// ---------------------------------------------------------------------------
// 纯函数内核：各段读数
// ---------------------------------------------------------------------------

/** 沿路径取值：缺字段给 'missing'，非布尔脏值给 'invalid:类型'。 */
function readSwitch(container: Record<string, unknown> | null | undefined, path: string[]): { current: unknown; default: unknown } {
  let cursor: unknown = container;
  let ok = true;
  for (const key of path) {
    if (!cursor || typeof cursor !== 'object') {
      ok = false;
      break;
    }
    cursor = (cursor as Record<string, unknown>)[key];
  }
  let fallback: unknown = DEFAULT_SETTINGS;
  for (const key of path) {
    if (!fallback || typeof fallback !== 'object') {
      fallback = null;
      break;
    }
    fallback = (fallback as Record<string, unknown>)[key];
  }
  const current = !ok || cursor === undefined ? 'missing' : typeof cursor === 'boolean' ? cursor : `invalid:${cursor === null ? 'null' : typeof cursor}`;
  return { current, default: fallback === undefined ? null : fallback };
}

const SWITCH_ROWS: ReadonlyArray<readonly [readonly string[], string, string, MediaStateDiagSwitch['consumer']]> = [
  [['emby', 'libraryEnabled'], '媒体库同步的总闸：关着就不再向 Emby/Jellyfin 要名单（番号库那两枚牌子本身不看它，它只管名单新不新）', '本机这份名单从此不更新，越用越旧', '资料库同步'],
  [['emby', 'enabled'], '旧版总闸（现在由番号识别与媒体库两个开关拼出来的兼容字段，只作旧读点）', '单看它判断不准，以上面那条为准', '资料库同步'],
  [['emby', 'recognitionEnabled'], '番号识别开关：只影响把页面上的番号变成链接，不参与入库与已看判定', '关了不影响牌子', '站点列表徽章'],
  [['emby', 'libraryStatus', 'enabled'], '站点列表上的入库徽章：关了站点页看不到徽章；番号库里的牌子不受这条影响', '站点页没徽章', '站点列表徽章'],
  [['libraryMatchStatus', 'enabled'], '站点列表「资料库匹配」徽章的聚合开关（默认关）', '站点页徽章不显示', '站点列表徽章'],
  [['display', 'hideInMediaLibrary'], '站点列表「隐藏资料库已入库的影片」', '站点列表不做这项隐藏', '站点列表隐藏'],
  [['display', 'hideRealWatched'], '站点列表「隐藏真实已看的影片」', '站点列表不做这项隐藏', '站点列表隐藏'],
];

/** 开关读数：只列会影响这条判定链的那些。 */
export function buildSwitches(settings: Record<string, unknown> | null): MediaStateDiagSwitch[] {
  return SWITCH_ROWS.map(([path, affects, whenOff, consumer]) => {
    const read = readSwitch(settings, [...path]);
    return {
      path: path.join('.'),
      current: read.current,
      defaultValue: read.default,
      affects,
      whenOff,
      // 番号库那两枚牌子不看任何开关（mediaStateFilterRuntime 只读名单与服务器列表）
      gatesRecordsChip: false,
      consumer,
    };
  });
}

/** 每台服务器的安全读数 + 判定链认不认它。 */
export function buildServers(
  servers: unknown,
  embyIndex: EmbyLibraryIndex | null,
): { rows: MediaStateDiagServer[]; configuredKeys: Set<string> } {
  const configuredKeys = getConfiguredServerKeys(servers);
  const list = Array.isArray(servers) ? (servers as Array<Record<string, unknown> | null>) : [];

  // 名单里的条目按两种键各数一遍：判定链实际用的归一（小写）键，与只看主机端口的键。
  // 两者数量不一致 = 条目还活着、却因路径前缀或端口写法对不上而全部失效
  // （地址大小写这一档自 12-04 起两侧同键，不再是分叉来源）。
  const byLowerKey = new Map<string, number>();
  const byHostKey = new Map<string, number>();
  for (const entries of Object.values(embyIndex?.entries || {})) {
    for (const entry of entries || []) {
      const lower = getEntryServerIndexKey(entry);
      const host = `${entry.serverType}:${urlAuthority(entry.serverUrl).hostPort}`;
      byLowerKey.set(lower, (byLowerKey.get(lower) || 0) + 1);
      byHostKey.set(host, (byHostKey.get(host) || 0) + 1);
    }
  }

  const rows: MediaStateDiagServer[] = list.map((rawServer) => {
    const server = (rawServer || {}) as Record<string, unknown>;
    const url = String(server.url || '');
    const type = String(server.type || 'emby');
    const normalizedUrl = displayServerUrl(url);
    const trimmedType = type === 'jellyfin' ? 'jellyfin' : 'emby';
    const lowerKey = serverKeyOf(trimmedType, url);
    const enabled = server.enabled !== false;
    const hasCredential = isSyncEligibleServer(server);
    const authority = urlAuthority(url);
    const entriesInIndex = byLowerKey.get(lowerKey) || 0;
    const entriesMatched = entriesInIndex;
    const entriesOnSameHost = byHostKey.get(`${trimmedType}:${authority.hostPort}`) || 0;
    const recognizedByMatcher = configuredKeys.has(lowerKey);

    let excludedBecause = '';
    if (!url.trim()) excludedBecause = '地址是空的，这一台直接不参与匹配';
    else if (!enabled) excludedBecause = '这一台被停用（enabled=false），不参与匹配';
    else if (!hasCredential) excludedBecause = '这一台没填任何凭据（密钥/登录令牌/账号+密码都没有），同步侧根本不会去问它';
    else if (!recognizedByMatcher) excludedBecause = '判定链没把它算进去（类型或地址写法和名单里存的对不上）';
    else if (entriesMatched === 0 && entriesOnSameHost > 0) excludedBecause = '这台算进白名单了，名单里也有同一台机器的条目，但键写法不一样（路径、大小写或端口），一条都对不上';
    else if (entriesInIndex === 0) excludedBecause = '这台算进白名单，但名单里没有它的一条：这台还没同步过，或同步失败了';

    return {
      displayName: String(server.name || (trimmedType === 'jellyfin' ? 'Jellyfin' : 'Emby')),
      type,
      hostPort: authority.hostPort,
      urlUnreadable: authority.unreadable,
      hasPath: authority.hasPath,
      urlCaseDiffers: normalizedUrl !== serverUrlKey(url),
      enabled,
      hasCredential,
      hitKey: safeServerKey(trimmedType, url),
      recognizedByMatcher,
      contributesMatches: entriesMatched > 0,
      entriesInIndex,
      entriesOnSameHost,
      entriesMatched,
      keyCaseDiffers: entriesOnSameHost > 0 && entriesMatched === 0,
      caseOnlyMismatch: entriesInIndex > 0 && entriesMatched === 0,
      pathMismatch: entriesOnSameHost > 0 && entriesInIndex === 0,
      excludedBecause,
    };
  });

  return { rows, configuredKeys };
}

/** 番号问题的三个口径（写进返回值，免得两边理解不一致）。 */
const CODE_ISSUE_DEFINITIONS = {
  emptyCode: 'normalizeVideoCode(键) 给出 null：这条键拿去查什么都查不到',
  notCanonical: '归一后的值不等于键本身：判定链拿归一后的值去查，这条键永远落在空位上',
  truncated: '键长正好 25（取首词的上限）、或以 -/_ 结尾、或整串没有数字：像是被切掉一截',
} as const;

/** 疑似被截断的判定（口径见 CODE_ISSUE_DEFINITIONS）。 */
export function looksTruncated(code: string): boolean {
  const text = String(code || '');
  if (!text) return false;
  return text.length === 25 || /[-_]$/u.test(text) || !/\d/u.test(text);
}

/** 逐条数番号问题，并给最多 3 个样例番号。 */
function auditCodes(codes: Iterable<string>): { empty: number; notCanonical: number; truncated: number; samples: string[] } {
  let empty = 0;
  let notCanonical = 0;
  let truncated = 0;
  const samples: string[] = [];
  for (const code of codes) {
    const normalized = normalizeVideoCode(code);
    const broken = normalized === null || normalized !== code;
    if (normalized === null) empty += 1;
    if (broken) notCanonical += 1;
    if (looksTruncated(code)) truncated += 1;
    if (broken && samples.length < 3) samples.push(String(code));
  }
  return { empty, notCanonical, truncated, samples };
}

/** computeWatchState 为什么给出这个结果（一句大白话）。 */
export function explainWatchState(userData: EmbyWatchUserData | null | undefined): string {
  const threshold = DEFAULT_WATCHED_PERCENT_THRESHOLD;
  if (!userData) return '资料库那头没给这条任何播放记录（只说明有这部片），所以只算已入库，不算已看';
  if (userData.played === true) return '资料库那头把它标成了已看（played=true），所以算已看';
  if (userData.percent >= threshold) return `进度 ${Math.round(userData.percent)}%，到了 ${threshold}% 这条线，算已看`;
  if (userData.positionTicks > 0 || userData.percent >= 1) {
    return `只播到 ${Math.round(userData.percent)}%，没到 ${threshold}% 这条线，算在看，不算已看`;
  }
  return '进度是 0，也没标已看，只算已入库';
}

/** 各来源索引的条数与新鲜度。 */
export function buildIndexSources(
  snapshot: MediaStateDiagSnapshot,
  configuredKeys: Set<string>,
): MediaStateDiagIndexSource[] {
  const { embyIndex, drive115State, localState, watchEvidence, nowMs } = snapshot;
  const sources: MediaStateDiagIndexSource[] = [];

  const embyKeys = Object.keys(embyIndex?.entries || {});
  let entryCount = 0;
  let withPlayback = 0;
  let watched = 0;
  let recognized = 0;
  for (const entries of Object.values(embyIndex?.entries || {})) {
    for (const entry of entries || []) {
      entryCount += 1;
      if (entry.userData) withPlayback += 1;
      if (computeWatchState(entry.userData) === 'watched') watched += 1;
      // 取证计数必须跟判定链同键（configuredKeys 是 serverKeyOf 形态）：
      // 之前这里拿大小写敏感那把比，条目明明命中却报「没认出」，把人往错方向带。
      if (configuredKeys.has(serverKeyOf(entry.serverType, entry.serverUrl))) recognized += 1;
    }
  }
  const embyAudit = auditCodes(embyKeys);
  sources.push({
    source: 'emby',
    present: Boolean(embyIndex),
    lastSyncAt: typeof embyIndex?.updatedAt === 'number' ? embyIndex.updatedAt : null,
    ageMs: typeof embyIndex?.updatedAt === 'number' ? Math.max(0, nowMs - embyIndex.updatedAt) : null,
    entryCount,
    codeCount: embyKeys.length,
    withPlaybackCount: withPlayback,
    watchedCount: watched,
    recognizedCount: recognized,
    emptyCodeCount: embyAudit.empty,
    notCanonicalCodeCount: embyAudit.notCanonical,
    truncatedCodeCount: embyAudit.truncated,
    sampleCodes: embyAudit.samples,
    countingNote: '带播放状态=条目有 userData 摘要；已看=computeWatchState 给出 watched（played 或进度≥90）',
  });

  const driveEntries = drive115State?.entries || [];
  const driveCodes = driveEntries.map((entry) => String(entry.code || ''));
  const driveBlank = driveCodes.filter((code) => !code.trim()).length;
  const driveAudit = auditCodes(driveCodes.filter((code) => code.trim() !== ''));
  sources.push({
    source: 'drive115',
    present: Boolean(drive115State),
    lastSyncAt: typeof drive115State?.updatedAt === 'number' ? drive115State.updatedAt : null,
    ageMs: typeof drive115State?.updatedAt === 'number' ? Math.max(0, nowMs - drive115State.updatedAt) : null,
    entryCount: driveEntries.length,
    codeCount: new Set(driveCodes.filter((code) => code.trim() !== '')).size,
    withPlaybackCount: 0,
    watchedCount: 0,
    recognizedCount: null,
    emptyCodeCount: driveBlank + driveAudit.empty,
    notCanonicalCodeCount: driveAudit.notCanonical,
    truncatedCodeCount: driveAudit.truncated,
    sampleCodes: driveAudit.samples,
    countingNote: '115 网盘只给"有没有这部片"，本身不带播放状态，所以带播放状态与已看两项恒为 0',
  });

  const localEntries = localState?.entries || [];
  const localAudit = auditCodes(localEntries.map((entry) => String(entry.code || '')));
  sources.push({
    source: 'localMedia',
    present: Boolean(localState),
    lastSyncAt: typeof localState?.updatedAt === 'number' ? localState.updatedAt : null,
    ageMs: typeof localState?.updatedAt === 'number' ? Math.max(0, nowMs - localState.updatedAt) : null,
    entryCount: localEntries.length,
    codeCount: new Set(localEntries.map((entry) => entry.code)).size,
    withPlaybackCount: 0,
    watchedCount: 0,
    recognizedCount: null,
    emptyCodeCount: localAudit.empty,
    notCanonicalCodeCount: localAudit.notCanonical,
    truncatedCodeCount: localAudit.truncated,
    sampleCodes: localAudit.samples,
    countingNote: '本地文件索引同上：只证明文件在，不证明看过',
  });

  const evidenceState = normalizeWatchEvidence(watchEvidence);
  const evidenceKeys = Object.keys(evidenceState.titles);
  let evidenceWatched = 0;
  for (const bucket of Object.values(evidenceState.titles)) {
    const facts = [bucket.legacy, ...Object.values(bucket.copies || {})];
    if (facts.some((fact) => Boolean(fact) && hasWatchedEvidence(fact))) evidenceWatched += 1;
  }
  // 证据的键在读取时就被强制大写，"写法不对"这类计数没有意义；
  // 有意义的样例是：已看证据里的番号在本机名单里已经找不到对应条目了。
  const embyKeySet = new Set(embyKeys.map((key) => key.toUpperCase()));
  const orphanWatched = Object.entries(evidenceState.titles)
    .filter(([key, bucket]) => !embyKeySet.has(key)
      && [bucket.legacy, ...Object.values(bucket.copies || {})].some((fact) => Boolean(fact) && hasWatchedEvidence(fact)))
    .map(([key]) => key);
  sources.push({
    source: 'watchEvidence',
    present: evidenceKeys.length > 0,
    lastSyncAt: null,
    ageMs: null,
    entryCount: evidenceKeys.length,
    codeCount: evidenceKeys.length,
    withPlaybackCount: evidenceKeys.length,
    watchedCount: evidenceWatched,
    recognizedCount: null,
    emptyCodeCount: 0,
    notCanonicalCodeCount: orphanWatched.length,
    truncatedCodeCount: evidenceKeys.filter((key) => looksTruncated(key)).length,
    sampleCodes: orphanWatched.slice(0, 3),
    countingNote: 'notCanonicalCodeCount 这一格在本来源里表示：已看证据的番号在本机名单里已无对应条目（键读取时已强制大写，写法类计数无意义）；本来源没有同步时刻',
  });

  return sources;
}

/** 番号库里可用来对番号的所有键 → 记录。 */
function buildRecordCodeIndex(records: VideoRecord[]): Map<string, VideoRecord[]> {
  const map = new Map<string, VideoRecord[]>();
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const keys = new Set<string>();
    for (const raw of [record.videoCode, record.id]) {
      const text = String(raw ?? '').trim();
      if (!text) continue;
      keys.add(text.toUpperCase());
      const normalized = normalizeVideoCode(text);
      if (normalized) keys.add(normalized);
    }
    for (const key of keys) {
      const bucket = map.get(key);
      if (bucket) bucket.push(record);
      else map.set(key, [record]);
    }
  }
  return map;
}

/** 名单条目里属于「判定链认得的服务器」的那些。 */
function findConfiguredEntries(entries: EmbyLibraryIndexEntry[], configuredKeys: Set<string>): EmbyLibraryIndexEntry[] {
  // 与判定链同一个谓词（地址大小写不敏感）：这里自己再拼一份保留大小写的键，
  // 就会报出一个判定链其实已经不存在的分叉。
  return entries.filter((entry) => isEntryOnConfiguredServer(entry, configuredKeys));
}

/** 名单里存的番号 → 对应记录（按大写与归一键两路回收）。 */
function recordsFor(recordCodes: Map<string, VideoRecord[]>, code: string): VideoRecord[] {
  const byUpper = recordCodes.get(String(code || '').trim().toUpperCase());
  if (byUpper) return byUpper;
  const normalized = normalizeVideoCode(code);
  return normalized ? (recordCodes.get(normalized) || []) : [];
}

/**
 * 五类失败各自的判定依据（对应判定链的实际取法，改那边要同步改这里）：
 * - codeUnnormalizable：normalizeVideoCode(键) === null → libraryIndex.ts:276 归一后拿空串查不到；
 *   115 侧对应 store.ts:323（code 空串直接不参与命中）。
 * - codeNotInRecords：归一后有值，但番号库里按大写与归一键两路都取不到记录（mediaStateModel.ts:101-103
 *   的候选取法），或名单里存的键不是归一形态（:107 走 findLibraryMatches 归一，记录那边没归一到同值）。
 * - serverNotEnabled：记录对得上，但条目键不在 configuredMatches.ts:24/42 算出的白名单里
 *   （enabled:false、地址写法不一致、类型不一致；同步侧另有 serverEligibility.ts:24-30 的凭据要求）。
 * - watchStateNotWatched：条目被认得，但 computeWatchState 不给 watched（watchState.ts:86：
 *   played 或 percent≥90 才算），或已看清单里没这个键（mediaStateModel.ts:110 只做大写比对，不归一）。
 * - pinnedOff：normalizeMediaStateOverrides 读出 realWatched===false（mediaStateModel.ts:120-124
 *   钉住优先于派生），本来能判到已看也被压回去。
 */
const MISS_REASON_LABELS: Record<MediaStateDiagMissReason, string> = {
  codeUnnormalizable: '番号读不出来（这条键变不成能查的番号）',
  codeNotInRecords: '番号读得出来，但番号库里没有这个番号',
  serverNotEnabled: '番号对上了，但这条所在的服务器不算数（停用 / 地址写法不一致 / 没凭据）',
  watchStateNotWatched: '番号对上了、服务器也算数，但播放状态不是「已看」',
  pinnedOff: '本来判成了已看，但这一条被人工钉住关掉了',
};

const MISS_ORDER: readonly MediaStateDiagMissReason[] = [
  'serverNotEnabled',
  'watchStateNotWatched',
  'codeUnnormalizable',
  'pinnedOff',
  'codeNotInRecords',
];

function emptyMissTotals(): Record<MediaStateDiagMissReason, number> {
  return { codeUnnormalizable: 0, codeNotInRecords: 0, serverNotEnabled: 0, watchStateNotWatched: 0, pinnedOff: 0 };
}

/** 挑「名单里有、番号库这边没命中」的样本：全量分类计数 + 最多 10 条样本。 */
export function buildSampleMisses(context: MediaStateDiagContext): MediaStateDiagResult['sampleMisses'] {
  const totals = emptyMissTotals();
  const items: MediaStateDiagMiss[] = [];
  const { snapshot, configuredKeys, hitMap, watchedKeys, localCodes, recordCodes } = context;
  const push = (miss: MediaStateDiagMiss): void => {
    totals[miss.reason] += 1;
    if (items.length < 10) items.push(miss);
  };
  const pushCountOnly = (reason: MediaStateDiagMissReason): void => {
    totals[reason] += 1;
  };

  const classify = (
    code: string,
    sourceLabel: string,
    serverKey: string,
    entries: EmbyLibraryIndexEntry[],
    hasAnySourceHit: boolean,
  ): void => {
    const normalized = normalizeVideoCode(code);
    const matched = findConfiguredEntries(entries, configuredKeys);
    const records = recordsFor(recordCodes, code);
    // 键存成了非归一形态：判定链按归一后的值去查，这条路本来就通不到任何记录
    if (normalized && normalized !== code && records.length) {
      push({
        code,
        normalizedCode: normalized,
        reason: 'codeNotInRecords',
        reasonLabel: MISS_REASON_LABELS.codeNotInRecords,
        detail: `名单里这条存成 ${code}，归一后是 ${normalized}；判定链按归一后的值去查名单，落不到这条上`,
        serverKey,
        watchState: matched.length ? computeWatchState(matched[0].userData) : '',
      });
      return;
    }
    if (!records.length) {
      push({
        code,
        normalizedCode: normalized,
        reason: 'codeNotInRecords',
        reasonLabel: MISS_REASON_LABELS.codeNotInRecords,
        detail: `${sourceLabel}里有这个番号，番号库里搜不到对应记录：牌子上哪儿都挂不上`,
        serverKey,
        watchState: '',
      });
      return;
    }
    if (!hasAnySourceHit && matched.length === 0) {
      push({
        code,
        normalizedCode: normalized,
        reason: 'serverNotEnabled',
        reasonLabel: MISS_REASON_LABELS.serverNotEnabled,
        detail: entries.length > 0
          ? `这条在名单里记的服务器写法（${serverKey || '读不出'}）和当前设置里对不上，判定链当它不存在`
          : '这条只存在于没启用或没凭据的那台上，判定链不认',
        serverKey,
        watchState: '',
      });
      return;
    }
    const watchedFromEntries = matched.some((entry) => computeWatchState(entry.userData) === 'watched');
    // 已看清单是按名单里存的键大写收的，所以这里按存的键原样大写去比（与判定链同口径）
    const watchedByCode = watchedKeys.has(String(code).trim().toUpperCase());
    if (!watchedFromEntries && !watchedByCode) {
      const states = (matched.length ? matched : entries).map((entry) => computeWatchState(entry.userData));
      push({
        code,
        normalizedCode: normalized,
        reason: 'watchStateNotWatched',
        reasonLabel: MISS_REASON_LABELS.watchStateNotWatched,
        detail: `名单里这条的播放状态是 ${states.join('/') || '没有'}，没到「已看」那条线`,
        serverKey,
        watchState: states[0] || '',
      });
      return;
    }
    const pinnedOff = records.some((record) => normalizeMediaStateOverrides(record.mediaStateOverrides)?.realWatched === false);
    const inHitMap = records.some((record) => hitMap.get(getMediaStateRecordKey(record))?.realWatched === true);
    if (pinnedOff && !inHitMap) {
      push({
        code,
        normalizedCode: normalized,
        reason: 'pinnedOff',
        reasonLabel: MISS_REASON_LABELS.pinnedOff,
        detail: '这条在编辑里被钉成「不算已看」，钉住优先于资料库判定，不会再自己变回来',
        serverKey,
        watchState: 'watched',
      });
      return;
    }
    if (!inHitMap) {
      push({
        code,
        normalizedCode: normalized,
        reason: 'codeNotInRecords',
        reasonLabel: MISS_REASON_LABELS.codeNotInRecords,
        detail: `播放状态到已看了，命中表里却找不到这条记录（主键 ${getMediaStateRecordKey(records[0]) || '空'}）：番号写法或记录主键对不上`,
        serverKey,
        watchState: 'watched',
      });
    }
  };

  for (const [code, entries] of Object.entries(snapshot.embyIndex?.entries || {})) {
    const list = entries || [];
    if (normalizeVideoCode(code) === null) {
      push({
        code,
        normalizedCode: null,
        reason: 'codeUnnormalizable',
        reasonLabel: MISS_REASON_LABELS.codeUnnormalizable,
        detail: '这条键归一后是空的：判定链拿归一后的值去查，它永远查不到',
        serverKey: list.length ? safeServerKey(list[0].serverType, list[0].serverUrl) : '',
        watchState: '',
      });
      continue;
    }
    classify(code, 'Emby/Jellyfin 名单', list.length ? safeServerKey(list[0].serverType, list[0].serverUrl) : '', list, false);
  }

  for (const entry of snapshot.drive115State?.entries || []) {
    const code = String(entry.code || '');
    if (!code.trim()) {
      pushCountOnly('codeUnnormalizable');
      continue;
    }
    classify(code, '115 网盘', 'drive115', [], hasDrive115Hit(snapshot.drive115State, code));
  }

  for (const code of localCodes) {
    classify(code, '本地文件', 'localMedia', [], hasLocalMediaHit(localCodes, code));
  }

  return { totals, items, finding: describeMissTotals(totals) };
}

function describeMissTotals(totals: Record<MediaStateDiagMissReason, number>): string {
  const total = MISS_ORDER.reduce((sum, key) => sum + totals[key], 0);
  if (!total) return '名单里没有「该有牌子却没牌」的条目，看不出主要失败模式';
  const dominant = MISS_ORDER.reduce((best, key) => (totals[key] > totals[best] ? key : best), MISS_ORDER[0]);
  return `失败最集中在这一类：${MISS_REASON_LABELS[dominant]}（${totals[dominant]}/${total} 条）`;
}

/** 候选键：番号优先、记录 id 兜底（照抄判定链的取法）。 */
function buildCandidates(record: VideoRecord | null, trimmed: string): MediaStateDiagCandidate[] {
  const pairs: Array<['videoCode' | 'id', string]> = record
    ? [['videoCode', String(record.videoCode ?? '').trim()], ['id', String(record.id ?? '').trim()]]
    : [['videoCode', trimmed]];
  const out: MediaStateDiagCandidate[] = [];
  const seen = new Set<string>();
  for (const [from, raw] of pairs) {
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    out.push({
      from,
      raw,
      normalized: normalizeVideoCode(raw),
      hit: { inLibrary: false, realWatched: false },
      indexEntries: 0,
      configuredEntries: 0,
      used: false,
    });
  }
  return out;
}

/** 逐环判定（一条记录 / 一个番号）。 */
export function buildJoin(trimmed: string, context: MediaStateDiagContext): MediaStateDiagJoin {
  const { snapshot, servers, configuredKeys, sources, hitMap, watchedKeys, localCodes } = context;
  const { embyIndex, drive115State, settings, records } = snapshot;
  const embySource = sources.find((row) => row.source === 'emby');

  const byId = records.find((record) => String(record.id || '').trim() === trimmed);
  const byCode = byId
    ? undefined
    : records.find((record) => {
        const raw = String(record.videoCode || '').trim();
        if (!raw) return false;
        if (raw.toUpperCase() === trimmed.toUpperCase()) return true;
        const normalizedRecord = normalizeVideoCode(raw);
        const normalizedInput = normalizeVideoCode(trimmed);
        return Boolean(normalizedRecord) && normalizedRecord === normalizedInput;
      });
  const record = byId || byCode || null;
  const resolvedBy: MediaStateDiagJoin['resolvedBy'] = byId ? 'recordId' : record ? 'videoCode' : 'codeOnly';
  const recordKey = record ? getMediaStateRecordKey(record) : '';
  const uiHit = record && recordKey ? (hitMap.get(recordKey) ?? null) : null;

  const candidates = buildCandidates(record, trimmed);
  // 每个候选各自跑一遍判定链用的同一批函数（不自己重写口径），并把「过滤服务器前的条数」留下
  for (const candidate of candidates) {
    const entries = findLibraryMatches(embyIndex, candidate.raw);
    const matched = findConfiguredEntries(entries, configuredKeys);
    const embyHit = computeEmbyHidingHit(embyIndex, candidate.raw, snapshot.servers);
    const inLibrary = hasCatalogPresence(embyIndex, candidate.raw, snapshot.servers)
      || embyHit.inLibrary
      || hasDrive115Hit(drive115State, candidate.raw)
      || hasLocalMediaHit(localCodes, candidate.raw);
    candidate.indexEntries = entries.length;
    candidate.configuredEntries = matched.length;
    // 与判定链同一个口径（mediaStateModel 现在两维共用 videoCodeLookupKeys），
    // 否则这个入口会报出一个已经不存在的双口径，把排查带去错方向。
    candidate.hit = { inLibrary, realWatched: matchesWatchedCode(watchedKeys, candidate.raw) };
  }
  const usedCandidate = candidates.find((candidate) => candidate.hit.inLibrary || candidate.hit.realWatched) || null;
  for (const candidate of candidates) candidate.used = candidate === usedCandidate;

  const matchedEntries: EmbyLibraryIndexEntry[] = [];
  let rawEntryCount = 0;
  for (const candidate of candidates) {
    const entries = findLibraryMatches(embyIndex, candidate.raw);
    rawEntryCount += entries.length;
    for (const entry of findConfiguredEntries(entries, configuredKeys)) {
      if (!matchedEntries.includes(entry)) matchedEntries.push(entry);
    }
  }

  const rings: MediaStateDiagRing[] = [];
  const push = (ring: number, name: string, passed: boolean, finding: string): void => {
    rings.push({ ring, name, passed, finding });
  };

  const libraryEnabled = isEmbyLibraryEnabled((settings?.emby || null) as { enabled?: unknown; recognitionEnabled?: unknown; libraryEnabled?: unknown } | null);
  push(1, '资料库同步的总闸', libraryEnabled, libraryEnabled
    ? '媒体库同步是开着的，本机这份名单会被更新'
    : `媒体库同步总开关（emby.libraryEnabled）读出来是${isLibraryFeatureEnabled(settings?.emby) ? '开的，但界面判定用的字段是关' : '关'}：本机不会再向 Emby/Jellyfin 要名单，手上这份只会越来越旧`);

  const recognizedServers = servers.filter((server) => server.recognizedByMatcher);
  push(2, '有哪些服务器算数', recognizedServers.length > 0, servers.length === 0
    ? '设置里一台媒体服务器都没有，入库与已看两维从第一步就没有来源'
    : recognizedServers.length === 0
      ? `${servers.length} 台全都不算：${servers.map((server) => server.excludedBecause).filter(Boolean)[0] || '都不被判定链认得'}`
      : `${servers.length} 台里 ${recognizedServers.length} 台算数（${recognizedServers.map((server) => server.displayName).join('、')}）`);

  const indexEntries = embySource?.entryCount ?? 0;
  push(3, '本机这份名单有没有东西', indexEntries > 0, indexEntries === 0
    ? '本机没有 Emby/Jellyfin 名单：一次都没同步成功，或最近一次同步把条目清空了'
    : `名单里有 ${indexEntries} 条（${embySource?.codeCount ?? 0} 个番号），${embySource?.withPlaybackCount ?? 0} 条带播放状态、${embySource?.watchedCount ?? 0} 条是已看，其中 ${embySource?.recognizedCount ?? 0} 条落在算数的服务器上，最后同步 ${formatAge(embySource?.ageMs ?? null)}`);

  const usable = candidates.filter((candidate) => candidate.normalized);
  const ring4Finding = !record
    ? usable.length
      ? `番号库里没找到「${trimmed}」这条记录；这个输入本身能归一成 ${usable[0].normalized}，先按它去名单里查`
      : `番号库里没找到「${trimmed}」这条记录，而且这个输入归一不出可用番号`
    : usable.length
      ? `候选键按番号优先、记录 id 兜底：${candidates.map((candidate) => `${candidate.from}=${candidate.normalized || '（归一不出）'}`).join('，')}`
      : '这条记录的番号与 id 都归一不出可用番号，两维判定拿不到键';
  push(4, '这一条能不能变成一个番号', usable.length > 0, ring4Finding);

  const anyHit = candidates.some((candidate) => candidate.hit.inLibrary);
  push(5, '在名单里对上了没有', anyHit, anyHit
    ? `对上了 ${matchedEntries.length} 条 Emby/Jellyfin 条目${candidates.some((candidate) => hasDrive115Hit(drive115State, candidate.raw)) ? '、含 115 网盘' : ''}${candidates.some((candidate) => hasLocalMediaHit(localCodes, candidate.raw)) ? '、含本地文件' : ''}`
    : rawEntryCount > 0
      ? `名单里其实有 ${rawEntryCount} 条同名条目，却都不落在算数的服务器上（地址写法或启用态对不上）`
      : '名单里没有任何条目用这个番号（存的是归一后的番号：下划线、空格、大小写都会让它落到别的格子里）');

  const entryReadings: MediaStateDiagEntryReading[] = matchedEntries.map((entry) => ({
    source: entry.serverType,
    serverKey: safeServerKey(entry.serverType, entry.serverUrl),
    userData: entry.userData
      ? { played: entry.userData.played, percent: entry.userData.percent, completionTime: entry.userData.lastPlayedAt }
      : null,
    watchState: computeWatchState(entry.userData),
    because: explainWatchState(entry.userData),
  }));
  const anyWatchedEntry = entryReadings.some((row) => row.watchState === 'watched');
  const onlyOtherSources = matchedEntries.length === 0
    && (candidates.some((candidate) => hasDrive115Hit(drive115State, candidate.raw)) || candidates.some((candidate) => hasLocalMediaHit(localCodes, candidate.raw)));
  push(6, '对上的条目算不算已看', anyWatchedEntry, entryReadings.length === 0
    ? onlyOtherSources
      ? '这条只在 115 网盘或本地文件里对上了：那两处只说明「有这部片」，本身不给播放状态'
      : '这一环没得判：上一环就没对上条目'
    : anyWatchedEntry
      ? '至少一条到「已看」'
      : entryReadings.map((row) => row.because).slice(0, 2).join('；'));

  // 候选的几种键形态都列出来给证据环用（与判定链同一套 videoCodeLookupKeys）：
  // 名单里的键历史上可能没归一，只按原样大写比会漏，诊断就会指错方向
  // 名单里的键历史上可能没归一（同一番号存成 ABC123 与 ABC-123 两种），
  // 这里跟着判定链一起把候选键形态都查一遍，报出来的才是判定真正用上的那一条。
  const keysChecked = [...new Set(candidates
    .flatMap((candidate) => videoCodeLookupKeys(candidate.raw))
    .filter((key) => key !== ''))];
  // 命中列表按归一键去重：投影集合里同一番号同时存了原样大写与归一形态，
  // 全列出来会让诊断看起来像命中了两条。
  const watchedKeysHit = [...new Set(
    keysChecked.filter((key) => watchedKeys.has(key)).map((key) => normalizeVideoCode(key) ?? key),
  )];
  const evidenceState = normalizeWatchEvidence(snapshot.watchEvidence);
  const facts = keysChecked.flatMap((key) => {
    const bucket = evidenceState.titles[key];
    if (!bucket) return [];
    const all = [bucket.legacy, ...Object.values(bucket.copies || {})];
    return all.filter((fact): fact is NonNullable<typeof fact> => Boolean(fact));
  });
  const revokedAt = facts.reduce((max, fact) => Math.max(max, Number(fact.revokedAt) || 0), 0);
  const lastPlayedAt = facts.reduce((max, fact) => Math.max(max, Number(fact.lastPlayedAt) || 0), 0);
  const anyWatchedFact = facts.some((fact) => hasWatchedEvidence(fact));
  const blockedByRevocation = revokedAt > 0 && lastPlayedAt <= revokedAt && !anyWatchedFact;
  const separatorGap = candidates.some((candidate) => candidate.normalized && candidate.normalized !== candidate.raw.toUpperCase());
  const evidenceFinding = blockedByRevocation
    ? `这条被记过一次「取消已看」（时刻 ${revokedAt}），而手头的播放时刻（${lastPlayedAt || '没有记时间'}）不比它新，已看就一直被这次取消挡着`
    : watchedKeysHit.length
      ? '合并后的已看清单里有这条（持久播放证据或资料库条目给的）'
      : anyWatchedEntry && separatorGap
        ? '条目本身到了已看，已看清单里却没有这条：名单里存的键写法与这条番号归一后不同形，判定链已把候选的几种写法都比过仍没命中——多半是这次扫描没记上它的播放时刻'
        : anyWatchedEntry
          ? '条目本身到了已看，合并后的已看清单里却没有它：这条的播放时刻没被记上，或它落在不算数的服务器上'
          : '合并后的已看清单里没有这条：本机没存过它的播放证据';
  push(7, '持久播放证据与取消已看', watchedKeysHit.length > 0, evidenceFinding);

  const shadowedByFirstCandidate = (() => {
    if (!usedCandidate) return '';
    const others = candidates.filter((candidate) => candidate !== usedCandidate && candidate.normalized);
    const better = others.find((candidate) => candidate.hit.realWatched && !usedCandidate.hit.realWatched);
    return better ? `第 ${usedCandidate === candidates[0] ? 1 : 2} 个候选（${better.from}）本来能判成已看，但判定链取到第一个有命中的候选就停了，没再看它` : '';
  })();
  push(8, '候选顺序有没有遮蔽', !shadowedByFirstCandidate, shadowedByFirstCandidate || '没有遮蔽：实际采用的就是唯一有命中的候选');

  const pinned = record ? normalizeMediaStateOverrides(record.mediaStateOverrides) : null;
  const chipEntry = resolveMediaStateChip(uiHit);
  const derivedInLibrary = candidates.some((candidate) => candidate.hit.inLibrary);
  const derivedRealWatched = candidates.some((candidate) => candidate.hit.realWatched) || watchedKeysHit.length > 0;
  const pinKilledRealWatched = pinned?.realWatched === false && derivedRealWatched;
  const pinKilledInLibrary = pinned?.inLibrary === false && derivedInLibrary;
  const pinKilled = pinKilledRealWatched || pinKilledInLibrary;
  const showable = Boolean(uiHit);
  const ring9Passed = Boolean(record) && Boolean(recordKey) && showable && !pinKilled;
  const ring9Finding = !record
    ? `番号库里没这条记录，牌子上哪儿都挂不上（牌子只挂在番号库记录上）`
    : !recordKey
      ? '这条记录既没 id 也没番号，界面按主键去查表拿到空串，必然查不到'
      : pinKilled
        ? `这条本来判到了${pinKilledRealWatched ? '已看' : '入库'}，但在编辑里被钉成「${pinKilledRealWatched ? '不算已看' : '不算入库'}」：钉住优先于资料库判定，不会再自己变回来`
        : pinned
          ? `这条钉住了（inLibrary=${pinned.inLibrary === undefined ? '没钉' : String(pinned.inLibrary)}，realWatched=${pinned.realWatched === undefined ? '没钉' : String(pinned.realWatched)}），钉住值与资料库判定一致，牌子照常显示`
          : showable
            ? `命中表里有它（主键 ${recordKey}），界面按这个主键查得到`
            : `命中表里没有主键 ${recordKey}：两维都是 false，界面拿不到牌子`;
  push(9, '人工钉住与界面拿不拿得到', ring9Passed, ring9Finding);

  const stopped = rings.find((row) => !row.passed);
  const chip = chipEntry ? chipEntry.label : '';
  const showsAs = chip && stopped
    ? `这一条界面上显示「${chip}」那枚牌子，但没能更进一步：第 ${stopped.ring} 环（${stopped.name}）没过——${stopped.finding}`
    : chip
      ? `这一条现在界面上应该显示「${chip}」那枚牌子`
      : stopped
        ? `这一条界面上什么都不显示：第 ${stopped.ring} 环（${stopped.name}）没过——${stopped.finding}`
        : '两维都判到了却没牌子——问题在界面取数那一步（列表走服务器模式时一律不挂牌子），或这条记录当前不在列表里';

  return {
    requested: trimmed,
    recordFound: Boolean(record),
    resolvedBy,
    note: record
      ? ''
      : rawEntryCount > 0 || candidates.some((candidate) => hasDrive115Hit(drive115State, candidate.raw) || hasLocalMediaHit(localCodes, candidate.raw))
        ? `查不到「${trimmed}」这条番号库记录，但名单里有它（${rawEntryCount} 条 Emby/Jellyfin 条目）：牌子只挂在番号库记录上，所以页面上哪儿都不会出现`
        : `查不到「${trimmed}」：番号库里没有 id 或番号等于它的记录，名单里也没有这个番号（番号要按存档里的写法，或直接传记录 id）`,
    record: record ? { id: String(record.id || ''), videoCode: String(record.videoCode || ''), recordKey } : null,
    candidates,
    rings,
    stoppedAtRing: stopped ? stopped.ring : null,
    matches: entryReadings,
    evidence: {
      keysChecked,
      watchedKeysHit,
      revokedAt: revokedAt || null,
      lastPlayedAt: lastPlayedAt || null,
      blockedByRevocation,
      finding: evidenceFinding,
    },
    final: {
      inLibrary: Boolean(uiHit?.inLibrary),
      realWatched: Boolean(uiHit?.realWatched),
      pinned,
    },
    display: { chip, hint: chipEntry ? chipEntry.hint : '', showsAs },
  };
}

function formatAge(ageMs: number | null): string {
  if (ageMs === null) return '从未';
  const minutes = Math.floor(ageMs / 60000);
  if (minutes < 1) return '刚才';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/** 一句结论 + 建议动作（不出现内部词）。 */
export function buildVerdict(
  context: MediaStateDiagContext,
  join: MediaStateDiagJoin | null,
): MediaStateDiagVerdict {
  const { snapshot, servers, configuredKeys, sources, hitMap, recordCodes } = context;
  const embySource = sources.find((row) => row.source === 'emby');
  const realWatchedHits = Array.from(hitMap.values()).filter((hit) => hit.realWatched).length;
  const inLibraryHits = Array.from(hitMap.values()).filter((hit) => hit.inLibrary).length;
  const dominant = dominantReason(context);

  if (join && !join.recordFound) {
    return { reading: join.note || `查不到「${join.requested}」这条番号库记录`, action: '把番号按存档里的写法再给一次，或直接把那条记录的 id 传进来', dominantReason: dominant };
  }
  if (join && join.stoppedAtRing) {
    const ring = join.rings.find((row) => row.ring === join.stoppedAtRing);
    if (join.display.chip) {
      return {
        reading: `这一条有「${join.display.chip}」这枚牌子，但停在这儿了：第 ${join.stoppedAtRing} 环（${ring?.name || ''}）没过——${ring?.finding || ''}`,
        action: actionForRing(join.stoppedAtRing),
        dominantReason: dominant,
      };
    }
    return { reading: `这一条断在第 ${join.stoppedAtRing} 环（${ring?.name || ''}）：${ring?.finding || ''}`, action: actionForRing(join.stoppedAtRing), dominantReason: dominant };
  }
  if (join && !join.stoppedAtRing && join.display.chip) {
    return {
      reading: `这一条是通的：${join.display.showsAs}`,
      action: join.display.chip === '真实已看'
        ? '页面上要没看到，先切到本地取数那一档刷新（服务器模式下不挂牌子）；还在就把这份读数发我们'
        : '这一条只到「已入库」，没到「真实已看」：去资料库那边把播放进度补上或标成已看，再同步一次',
      dominantReason: dominant,
    };
  }
  if (join && !join.stoppedAtRing) {
    return {
      reading: `这一条九环都过了，界面上却还是没牌子：${join.display.showsAs}`,
      action: '切到本地取数那一档并刷新番号库列表（服务器模式下不挂牌子）；仍没牌子就把这份读数发我们',
      dominantReason: dominant,
    };
  }
  if (servers.length === 0) {
    return { reading: '设置里一台媒体服务器都没有，所以入库与已看两维一律判不出来', action: '先去设置里把 Emby/Jellyfin 那台加好并启用', dominantReason: dominant };
  }
  if (configuredKeys.size === 0) {
    return { reading: `${servers.length} 台服务器一台都不算数，入库与已看两维一律判不出来`, action: `先解决这一条：${servers.map((server) => server.excludedBecause).filter(Boolean)[0] || '服务器写法对不上'}`, dominantReason: dominant };
  }
  const caseTrap = servers.find((server) => server.keyCaseDiffers);
  if (caseTrap) {
    return {
      reading: `${caseTrap.displayName} 在名单里有 ${caseTrap.entriesOnSameHost} 条同一台机器的条目，判定链却一条都不认：${mismatchKind(caseTrap)}`,
      action: caseTrap.pathMismatch
        ? '把设置里那台的地址改回和名单里一致（路径前缀去掉或补回来），再手动同步一次：路径一变，旧条目下次同步会被整批清掉，得重同步一遍'
        : '把设置里那台的地址改成和名单里完全一致（大小写、端口都算不一样），再手动同步一次',
      dominantReason: dominant,
    };
  }
  if (!embySource || !embySource.present || embySource.entryCount === 0) {
    return { reading: '本机没有资料库名单：一次都没同步成功，或最近一次同步把条目清空了', action: '在那台服务器上手动做一次同步，再回来跑这一行', dominantReason: dominant };
  }
  const librarySwitch = context.snapshot.settings?.emby as { libraryEnabled?: unknown } | undefined;
  if (librarySwitch && librarySwitch.libraryEnabled === false) {
    return { reading: '媒体库同步的总闸是关的：本机这份名单已经不再更新，牌子反映的是旧状态', action: '在设置里把媒体库同步打开并手动同步一次', dominantReason: dominant };
  }
  if ((embySource.watchedCount > 0) && realWatchedHits === 0) {
    return {
      reading: `名单里有 ${embySource.watchedCount} 条在资料库那头是已看，番号库却没挂上任何「真实已看」牌子（对番号这一步断了：能对上番号的记录有 ${recordCodes.size ? '一些' : '零'} 条）`,
      action: "拿其中一条的番号再跑一次：await window.__JAVDB_MEDIA_STATE_DIAG__('START-637')，看它停在哪一环",
      dominantReason: dominant,
    };
  }
  if (dominant === 'serverNotEnabled') {
    return { reading: '名单里大量条目记在「当前不算数」的服务器名下：地址写法或启用态一变，旧条目整批变成死的', action: '把服务器地址改回和名单一致，再手动同步一次', dominantReason: dominant };
  }
  if (dominant === 'watchStateNotWatched') {
    return { reading: '番号都对得上、服务器也算数，但那些条目在资料库那头的播放状态没到「已看」这条线', action: '在资料库里把它们标成已看（或进度到 90% 以上），再同步一次', dominantReason: dominant };
  }
  if (dominant === 'codeUnnormalizable') {
    return { reading: '名单里不少条目的番号键写法不对：归一之后变成另一个值或空，查一辈子也查不到', action: '看 index.sources 里 sampleCodes 那三个键，对照你那边番号的归一规则', dominantReason: dominant };
  }
  return {
    reading: `看不出成片失败：${inLibraryHits} 条记录拿到「已入库」、${realWatchedHits} 条拿到「真实已看」，名单那头 ${embySource.watchedCount} 条是已看`,
    action: "拿具体那条番号再问一次：await window.__JAVDB_MEDIA_STATE_DIAG__('START-637')",
    dominantReason: dominant,
  };
}

function dominantReason(context: MediaStateDiagContext): MediaStateDiagMissReason | 'none' {
  const totals = buildSampleMisses(context).totals;
  const dominant = MISS_ORDER.reduce((best, key) => (totals[key] > totals[best] ? key : best), MISS_ORDER[0]);
  return totals[dominant] > 0 ? dominant : 'none';
}

function actionForRing(ring: number): string {
  if (ring === 1) return '把设置里的媒体库同步打开，再手动同步一次';
  if (ring === 2) return '把服务器地址改成和名单里一致（大小写、端口、路径都算），确认它是启用状态且填了凭据';
  if (ring === 3) return '先做一次手动同步，让本机拿到名单';
  if (ring === 4) return '把这条记录的番号补全（写成 ABC-123 这种完整形式）';
  if (ring === 5) return '确认名单里这个番号到底存成什么写法，或对那台服务器重做一次同步';
  if (ring === 6) return '在资料库里把它标成已看，或把进度看到 90% 以上再同步';
  if (ring === 7) return '在那台服务器上重新播一次（新的播放时刻会盖过那次取消）；或在编辑里手工钉成已看';
  if (ring === 8) return '把这条记录的番号补成完整写法，让第一个候选就能对上';
  if (ring === 9) return '切到本地取数那一档并刷新；并确认这条记录没在回收站里';
  return '把这份读数整段发给我们';
}

/** 关键读数原样带出：只有条数、时间戳、键名与开关值。 */
function buildRaw(context: MediaStateDiagContext, join: MediaStateDiagJoin | null): Record<string, unknown> {
  const { snapshot, servers, configuredKeys, sources, hitMap } = context;
  const emby = snapshot.embyIndex;
  const evidenceState = normalizeWatchEvidence(snapshot.watchEvidence);
  const serverKeysInIndex = new Set<string>();
  for (const entries of Object.values(emby?.entries || {})) {
    for (const entry of entries || []) serverKeysInIndex.add(safeServerKey(entry.serverType, entry.serverUrl));
  }
  const library = (snapshot.settings?.emby || {}) as Record<string, unknown>;
  const state = snapshot.embyIndex as unknown as Partial<{ serverResults: Array<Record<string, unknown>>; libraryScopes: Record<string, string | null> }> | null;

  return {
    storageKeysRead: [
      STORAGE_KEYS.EMBY_LIBRARY_STATE,
      STORAGE_KEYS.DRIVE115_LIBRARY_STATE,
      STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE,
      STORAGE_KEYS.MEDIA_WATCH_EVIDENCE,
      STORAGE_KEYS.MEDIA_DELETION_HISTORY,
    ],
    recordsSource: snapshot.recordsSource,
    recordCount: snapshot.records.length,
    hitMapSize: hitMap.size,
    hitMapKeysSample: Array.from(hitMap.keys()).slice(0, 20),
    embyIndexPresent: Boolean(emby),
    embyIndexUpdatedAt: typeof emby?.updatedAt === 'number' ? emby.updatedAt : null,
    embyIndexCodeCount: Object.keys(emby?.entries || {}).length,
    embyIndexEntryKeysSample: Object.keys(emby?.entries || {}).slice(0, 20),
    embyCatalogSize: Object.keys(emby?.catalog || {}).length,
    embyLibraryScopes: Object.keys(state?.libraryScopes || {}).length,
    serverKeysInIndex: Array.from(serverKeysInIndex).slice(0, 20),
    configuredServerKeys: Array.from(new Set(Array.from(configuredKeys).map((key) => {
      const split = key.indexOf(':');
      return split < 0 ? safeServerKey(key, '') : safeServerKey(key.slice(0, split), key.slice(split + 1));
    }))),
    configuredServerKeysRawCount: configuredKeys.size,
    configuredServerKeysFoldedCount: new Set(Array.from(configuredKeys).map((key) => key.toLowerCase())).size,
    servers: servers.map((server) => ({
      displayName: server.displayName,
      type: server.type,
      hitKey: server.hitKey,
      hasPath: server.hasPath,
      urlCaseDiffers: server.urlCaseDiffers,
      enabled: server.enabled,
      recognized: server.recognizedByMatcher,
      entriesInIndex: server.entriesInIndex,
      entriesOnSameHost: server.entriesOnSameHost,
      entriesMatched: server.entriesMatched,
      caseOnlyMismatch: server.caseOnlyMismatch,
      pathMismatch: server.pathMismatch,
    })),
    embySwitchValues: {
      libraryEnabled: library.libraryEnabled,
      recognitionEnabled: library.recognitionEnabled,
      enabled: library.enabled,
      libraryStatusEnabled: (library.libraryStatus as Record<string, unknown> | undefined)?.enabled,
      syncIntervalMinutes: library.syncIntervalMinutes,
      realtimeCheckEnabled: (library.realtimeCheck as Record<string, unknown> | undefined)?.enabled,
    },
    libraryMatchStatusEnabled: (snapshot.settings?.libraryMatchStatus as Record<string, unknown> | undefined)?.enabled,
    hideInMediaLibrary: (snapshot.settings?.display as Record<string, unknown> | undefined)?.hideInMediaLibrary,
    hideRealWatched: (snapshot.settings?.display as Record<string, unknown> | undefined)?.hideRealWatched,
    drive115UpdatedAt: typeof snapshot.drive115State?.updatedAt === 'number' ? snapshot.drive115State.updatedAt : null,
    drive115EntryCount: snapshot.drive115State?.entries?.length ?? 0,
    drive115Stats: snapshot.drive115State?.stats ?? null,
    drive115LastError: snapshot.drive115State?.lastError ? redactUrlInText(String(snapshot.drive115State.lastError)) : '',
    localUpdatedAt: typeof snapshot.localState?.updatedAt === 'number' ? snapshot.localState.updatedAt : null,
    localEntryCount: snapshot.localState?.entries?.length ?? 0,
    watchEvidenceTitleCount: Object.keys(evidenceState.titles).length,
    watchEvidenceTitleKeysSample: Object.keys(evidenceState.titles).slice(0, 20),
    watchedKeysCount: projectWatchedKeys(snapshot.embyIndex, snapshot.servers, snapshot.watchEvidence).size,
    sourceCounts: sources.map((row) => ({ source: row.source, entryCount: row.entryCount, lastSyncAt: row.lastSyncAt, watchedCount: row.watchedCount, recognizedCount: row.recognizedCount })),
    serverResults: Array.isArray(state?.serverResults)
      ? state?.serverResults.map((row) => ({
          serverId: String(row.serverId || ''),
          serverType: String(row.serverType || ''),
          serverName: String(row.serverName || ''),
          success: row.success === true,
          itemCount: Number(row.itemCount) || 0,
          indexedCount: Number(row.indexedCount) || 0,
          uniqueCodeCount: typeof row.uniqueCodeCount === 'number' ? row.uniqueCodeCount : null,
          unrecognizedCount: typeof row.unrecognizedCount === 'number' ? row.unrecognizedCount : null,
          ambiguousCount: typeof row.ambiguousCount === 'number' ? row.ambiguousCount : null,
          complete: typeof row.complete === 'boolean' ? row.complete : null,
          checkedAt: Number(row.checkedAt) || 0,
          error: row.error ? redactUrlInText(String(row.error)) : '',
        }))
      : null,
    joinStoppedAtRing: join ? join.stoppedAtRing : null,
    joinRingNames: join ? join.rings.map((row) => `${row.ring}.${row.name}:${row.passed ? 'pass' : 'fail'}`) : null,
  };
}

/** 这一行拿不到的东西，直说。 */
function buildLimits(context: MediaStateDiagContext): string[] {
  const { snapshot } = context;
  const limits: string[] = [];
  if (!snapshot.records.length) limits.push('番号库记录一条都没读到（recordsSource 标了从哪儿试的）：先切到「番号库」标签页让记录载入，再跑这一行，否则第 4/5/9 环只能按输入那一条判断，失败样本也会偏少');
  limits.push('当前列表走本地取数还是服务器取数读不到：服务器模式下牌子一律不渲染，这一条要你在页面上确认');
  limits.push('站点页面上的徽章与隐藏结果读不到：那一步是页内标记，这里只给对应开关的读数');
  limits.push('名单条目里没有「播完时刻」这个字段，只有上次播放时间（userData.lastPlayedAt）：join.matches[].userData.completionTime 就是它');
  limits.push('Emby/Jellyfin 那头现在的实时状态读不到：这一行不发包，只看已经落到本机的那份名单');
  return limits;
}

/**
 * 纯函数内核：喂一份读数，产出整份诊断。单测跑的就是这里。
 */
export function buildMediaStateDiag(input: string | number | null | undefined, snapshot: MediaStateDiagSnapshot): MediaStateDiagResult {
  const nowMs = Number(snapshot.nowMs) || Date.now();
  const given = input === null || input === undefined ? '' : String(input).trim();
  const serverRead = buildServers(snapshot.servers, snapshot.embyIndex);
  const sources = buildIndexSources({ ...snapshot, nowMs }, serverRead.configuredKeys);
  const hitMap = buildMediaStateHitMap({
    records: snapshot.records,
    embyIndex: snapshot.embyIndex,
    drive115State: snapshot.drive115State,
    localState: snapshot.localState,
    watchEvidence: snapshot.watchEvidence,
    servers: snapshot.servers,
  });

  const context: MediaStateDiagContext = {
    snapshot: { ...snapshot, nowMs },
    servers: serverRead.rows,
    configuredKeys: serverRead.configuredKeys,
    sources,
    hitMap,
    watchedKeys: projectWatchedKeys(snapshot.embyIndex, snapshot.servers, snapshot.watchEvidence),
    localCodes: buildLocalMediaCodeSet(snapshot.localState),
    recordCodes: buildRecordCodeIndex(snapshot.records),
  };

  const embySource = sources.find((row) => row.source === 'emby');
  const recognizedServers = serverRead.rows.filter((server) => server.recognizedByMatcher);
  const caseTrap = serverRead.rows.find((server) => server.keyCaseDiffers);
  const settingsFinding = serverRead.rows.length === 0
    ? '设置里一台媒体服务器都没有：入库与已看两维从第一步就没有来源'
    : serverRead.configuredKeys.size === 0
      ? `一台都不算数：${serverRead.rows.map((server) => server.excludedBecause).filter(Boolean)[0] || '都不被判定链认得'}`
      : caseTrap
        ? `${caseTrap.displayName} 在名单里有 ${caseTrap.entriesOnSameHost} 条同一台机器的条目，判定链却一条都不认：${mismatchKind(caseTrap)}`
        : `${serverRead.rows.length} 台里 ${recognizedServers.length} 台被判定链认得；番号库那两枚牌子本身不看任何开关，开关只决定这份名单新不新、站点页有没有徽章`;

  const badCodes = (embySource?.notCanonicalCodeCount || 0) + (embySource?.emptyCodeCount || 0);
  const orphanSource = sources.find((row) => row.source === 'watchEvidence');
  const indexFinding = `${embySource && embySource.present
    ? `名单里有 ${embySource.entryCount} 条 / ${embySource.codeCount} 个番号，${embySource.withPlaybackCount} 条带播放状态、${embySource.watchedCount} 条是已看、${embySource.recognizedCount ?? 0} 条落在算数的服务器上，最后同步 ${formatAge(embySource.ageMs)}${badCodes > 0 ? `；另有 ${badCodes} 个番号写法不对（归一后对不上），样例：${embySource.sampleCodes.join('、')}` : ''}`
    : '本机没有 Emby/Jellyfin 名单（一次都没同步成功，或最近一次同步清空了）'}${(orphanSource?.notCanonicalCodeCount || 0) > 0
    ? `；另有 ${orphanSource?.notCanonicalCodeCount} 个番号本机存着已看记录、名单里却已经没有这部片了，样例：${(orphanSource?.sampleCodes || []).join('、')}`
    : ''}`;

  const join = given ? buildJoin(given, context) : null;
  const inputKind: MediaStateDiagResult['input']['kind'] = !given
    ? 'overall'
    : join && join.recordFound
      ? join.resolvedBy === 'recordId' ? 'recordId' : 'code'
      : 'unknown';

  return {
    checkedAt: nowMs,
    input: { given, kind: inputKind },
    settings: {
      switches: buildSwitches(snapshot.settings),
      servers: serverRead.rows,
      recognizedServerCount: serverRead.configuredKeys.size,
      finding: settingsFinding,
    },
    index: {
      sources,
      codeIssueDefinitions: { ...CODE_ISSUE_DEFINITIONS },
      finding: indexFinding,
    },
    join,
    sampleMisses: buildSampleMisses(context),
    verdict: buildVerdict(context, join),
    raw: scrub(buildRaw(context, join)),
    limits: buildLimits(context),
  };
}

// ---------------------------------------------------------------------------
// 采集层（只读）
// ---------------------------------------------------------------------------

function readStorageLocal(keys: string[]): Promise<Record<string, unknown>> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return Promise.resolve({});
  return new Promise<Record<string, unknown>>((resolve) => {
    try {
      chrome.storage.local.get(keys, (items) => resolve((items || {}) as Record<string, unknown>));
    } catch {
      resolve({});
    }
  });
}

async function defaultReadSettings(): Promise<Record<string, unknown> | null> {
  try {
    const { STATE } = await import('./state');
    if (STATE?.settings && typeof STATE.settings === 'object') return STATE.settings as unknown as Record<string, unknown>;
  } catch {
    // 控制面板还没初始化完，退到存储里那份
  }
  try {
    const { getSettings } = await import('../utils/storage');
    const settings = await getSettings();
    return (settings || null) as unknown as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

async function defaultReadRecords(): Promise<{ records: VideoRecord[]; source: string }> {
  try {
    const { STATE } = await import('./state');
    const records = Array.isArray(STATE?.records) ? STATE.records : [];
    if (records.length) return { records, source: 'state' };
  } catch {
    // 继续退到存储
  }
  const stored = await readStorageLocal([STORAGE_KEYS.VIEWED_RECORDS]);
  const raw = stored[STORAGE_KEYS.VIEWED_RECORDS];
  if (raw && typeof raw === 'object') {
    return { records: Object.values(raw as Record<string, VideoRecord>), source: 'storage:viewed' };
  }
  return { records: [], source: 'empty' };
}

function asEmbyIndex(raw: unknown): EmbyLibraryIndex | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<EmbyLibraryIndex>;
  if (!candidate.entries || typeof candidate.entries !== 'object') return null;
  return candidate as EmbyLibraryIndex;
}

/** 采一份只读快照：读存储与内存里的设置/记录，一个字节都不写。 */
export async function collectMediaStateSnapshot(deps: MediaStateDiagDeps = {}): Promise<MediaStateDiagSnapshot> {
  const now = deps.now ?? Date.now;
  const readStorage = deps.readStorage ?? readStorageLocal;
  const readSettings = deps.readSettings ?? defaultReadSettings;
  const readRecords = deps.readRecords ?? defaultReadRecords;

  const stored = await readStorage([
    STORAGE_KEYS.EMBY_LIBRARY_STATE,
    STORAGE_KEYS.DRIVE115_LIBRARY_STATE,
    STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE,
    STORAGE_KEYS.MEDIA_WATCH_EVIDENCE,
    STORAGE_KEYS.MEDIA_DELETION_HISTORY,
  ]);
  const [settings, recordsRead] = await Promise.all([readSettings(), readRecords()]);

  const embySection = (settings?.emby || {}) as Record<string, unknown>;
  const storedServers = embySection.mediaServers;

  return {
    settings: settings ?? null,
    servers: Array.isArray(storedServers) ? storedServers : null,
    embyIndex: asEmbyIndex(stored[STORAGE_KEYS.EMBY_LIBRARY_STATE]),
    drive115State: (stored[STORAGE_KEYS.DRIVE115_LIBRARY_STATE] || null) as Drive115LibraryIndexState | null,
    localState: parseLocalMediaLibraryIndex(stored[STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE]),
    watchEvidence: mergeWatchEvidenceStates(
      stored[STORAGE_KEYS.MEDIA_WATCH_EVIDENCE],
      evidenceFromDeletionHistory(stored[STORAGE_KEYS.MEDIA_DELETION_HISTORY]),
    ),
    records: recordsRead.records,
    recordsSource: recordsRead.source,
    nowMs: now(),
  };
}

/** 一行拿诊断：省略 input 出总体，给番号或记录 id 出逐环。 */
export async function runMediaStateDiag(
  input?: string | number | null,
  deps: MediaStateDiagDeps = {},
): Promise<MediaStateDiagResult> {
  const snapshot = await collectMediaStateSnapshot(deps);
  return buildMediaStateDiag(input, snapshot);
}

declare global {
  interface Window {
    __JAVDB_MEDIA_STATE_DIAG__?: (input?: string | number | null) => Promise<MediaStateDiagResult>;
  }
}

/** 挂到 window 上供控制台调用（幂等：重复调用不覆盖成多个包装）。 */
export function installMediaStateDiagConsoleEntry(host: Window = window): void {
  if (host.__JAVDB_MEDIA_STATE_DIAG__) return;
  host.__JAVDB_MEDIA_STATE_DIAG__ = (input?: string | number | null) => runMediaStateDiag(input);
}

/** 导出给测试用；控制台入口不暴露它。 */
export const __testing = {
  buildMediaStateDiag,
  buildSwitches,
  buildServers,
  buildIndexSources,
  buildSampleMisses,
  buildJoin,
  buildVerdict,
  explainWatchState,
  looksTruncated,
  safeServerKey,
  scrub,
  urlAuthority,
  MISS_REASON_LABELS,
  CODE_ISSUE_DEFINITIONS,
};
