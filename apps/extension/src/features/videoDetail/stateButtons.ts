/**
 * @file stateButtons.ts
 * @description 详情页快捷按钮四状态（设计稿 F8）：详情标题行之后一排四枚胶囊按钮
 *              「屏蔽 / 收藏 / 已下载 / 已看」。开=状态色填充白字（屏蔽 #CC0000、收藏 #F5A623、
 *              已下载 #2E7D32、已看 #1565C0），关=白底 1px 描边（#d9d9d9）墨字。
 *
 * 文件取舍（二选一，任务要求注释说明）：新建本文件而非扩展 favoriteRating.ts——
 * favoriteRating 是「收藏 + 评分」面板（心形按钮 + 五角星，自有 HTML 生成与重绘周期），
 * 四状态按钮行是独立控件行：屏蔽走 settings 规则（不写番号库记录）、门控与写入路径各不相同，
 * 并入同一类会把面板重绘与按钮态同步绞在一起。宿主锚点与 favoriteRating 同族：
 * 都插在详情标题行之后（favoriteRating 锚 `h2.title.is-4`，本模块锚适配器声明的
 * 标题宿主 badgeHost：JavBus `.container > h3`、JAVLibrary `.video_title`、AVMOO `h1`），
 * 两容器块级顺排、互不遮挡；演员备注徽章挂演员行、评论面板在页面更下方，均不同宿主。
 *
 * 状态写入（复用现有路径）：
 * - 已看 / 收藏 / 已下载：番号库记录读写（DB:VIEWED_GET / DB:VIEWED_PUT，与 favoriteRating
 *   同消息；写后 setContentRecord 同步页面缓存）。已看=status 'viewed'/'untracked'；
 *   收藏=isFavorite/favoritedAt（与 favoriteRating.toggleFavorite 同字段）；
 *   已下载=downloadedAt 时间戳（VideoRecord 最小新增字段，115 推送成功只写已看、无既有
 *   已下载标记，故按任务口径落最小字段）。
 * - 屏蔽：内容过滤黑名单（settings.contentFilter.keywordRules 追加/移除 keyword=番号、
 *   fields=['video-code']、action='hide' 的规则，saveSettingsSectionDelta 并发安全写；
 *   写后 contentFilterManager.updateKeywordRules 即时生效，列表页按番号隐藏该卡）。
 *
 * 门控：与「影片页收藏与评分」共用子开关 videoEnhancement.enableVideoFavoriteRating
 * （四状态含收藏、且同挂详情标题行区域，设置卡同名）；主开关 videoEnhancement.enabled
 * 关闭时经 isVideoEnhancementSubOn 一并压制 → 按钮撤除。
 * @module features/videoDetail
 */
import type { ExtensionSettings, KeywordFilterRule, VideoRecord } from '../../types';
import { STATE, setContentRecord, log } from '../contentState';
import { isVideoEnhancementSubOn } from './videoEnhancementGate';
import { sendRuntimeMessage } from '../../platform/browser/runtimeMessages';
import { showToast } from '../../platform/browser/toast';
import { getSettings, getValue, saveSettings } from '../../utils/storage';
import { STORAGE_KEYS } from '../../utils/config';
import { saveSettingsSectionDelta } from '../../utils/settingsDelta';
import { contentFilterManager } from '../contentFilter';
import { getFirstVideoCodeFromText } from '../../shared/utils/videoCodeExtractor';
import type { SitePage } from '../siteSupport';

/** 四状态键：屏蔽写 settings 规则，其余三维写番号库记录字段。 */
export type DetailStateKey = 'block' | 'favorite' | 'downloaded' | 'viewed';

interface DetailStateSpec {
    key: DetailStateKey;
    label: string;
    /** 开启态填充色（设计稿 F8 定稿）。 */
    onColor: string;
    titleOn: string;
    titleOff: string;
}

/** 按钮定义表（顺序即渲染顺序；文案与 title 为产品口吻）。 */
const DETAIL_STATE_SPECS: DetailStateSpec[] = [
    { key: 'block', label: '屏蔽', onColor: '#CC0000', titleOn: '取消屏蔽（列表页恢复显示）', titleOff: '屏蔽该影片（列表页隐藏）' },
    { key: 'favorite', label: '收藏', onColor: '#F5A623', titleOn: '取消收藏', titleOff: '添加到收藏' },
    { key: 'downloaded', label: '已下载', onColor: '#2E7D32', titleOn: '取消已下载标记', titleOff: '标记为已下载' },
    { key: 'viewed', label: '已看', onColor: '#1565C0', titleOn: '取消已看标记', titleOff: '标记为已观看' },
];

const CONTAINER_ID = 'jdb-detail-state-buttons';
const STYLE_ID = 'jdb-detail-state-buttons-style';

/** 详情标题行宿主选择器（按站点形态排列；无绑定页时 DOM 兜底依次尝试）。 */
const TITLE_ROW_SELECTORS = ['.container > h3', 'h2.title.is-4', '.video_title', 'h1'];

/** 依赖注入面：默认走真实服务（runtime 消息 / settings 存储 / 过滤引擎），测试可整体替换。 */
export interface DetailStateButtonsDeps {
    /** 读番号库记录（DB:VIEWED_GET）。 */
    readRecord: (videoId: string) => Promise<VideoRecord | undefined>;
    /** 写番号库记录（DB:VIEWED_PUT）；返回是否成功。 */
    writeRecord: (record: VideoRecord) => Promise<boolean>;
    /** 读设置（屏蔽态判定与写前重读）。 */
    readSettings: () => Promise<ExtensionSettings | null>;
    /** 屏蔽集合写入：on=true 追加黑名单规则，false 移除。 */
    writeBlockRules: (videoId: string, on: boolean) => Promise<void>;
    /** 记录写入成功后同步页面缓存（setContentRecord）。 */
    onRecordUpdated: (record: VideoRecord) => void;
}

const defaultDeps: DetailStateButtonsDeps = {
    async readRecord(videoId) {
        const response = await sendRuntimeMessage<{ success?: boolean; record?: VideoRecord } | undefined>({
            type: 'DB:VIEWED_GET',
            payload: { id: videoId },
        });
        return response?.success && response.record ? response.record : undefined;
    },
    async writeRecord(record) {
        const response = await sendRuntimeMessage<{ success?: boolean; skipped?: boolean } | undefined>({
            type: 'DB:VIEWED_PUT',
            payload: { record },
        });
        if (response?.skipped) {
            showToast(`${record.id} 在回收站中，跳过更新`, 'warning');
            return false;
        }
        return response?.success !== false;
    },
    async readSettings() {
        return getSettings();
    },
    async writeBlockRules(videoId, on) {
        const staleBase = await getSettings();
        await saveSettingsSectionDelta(
            {
                readRawSettings: () => getValue<Record<string, any> | undefined>(STORAGE_KEYS.SETTINGS, undefined),
                saveSettings: (next: any) => saveSettings(next),
            },
            staleBase,
            'contentFilter',
            (latestSection: Record<string, any>) => {
                const existing = Array.isArray(latestSection.keywordRules)
                    ? (latestSection.keywordRules as KeywordFilterRule[]).filter((rule): rule is KeywordFilterRule => Boolean(rule))
                    : [];
                const keywordRules = on
                    ? upsertBlockRule(existing, videoId)
                    : removeBlockRule(existing, videoId);
                contentFilterManager.updateKeywordRules(keywordRules);
                return { keywordRules };
            },
        );
    },
    onRecordUpdated(record) {
        setContentRecord(record);
    },
};

/** 屏蔽规则形态：keyword=番号、video-code 字段、hide、精确大小写（番号大小写敏感）。 */
function createBlockRule(videoId: string): KeywordFilterRule {
    return {
        id: `detail-state-block-${videoId}`,
        name: `隐藏: ${videoId}`,
        keyword: videoId,
        isRegex: false,
        caseSensitive: true,
        action: 'hide',
        enabled: true,
        fields: ['video-code'],
    };
}

/** 该番号是否已存在屏蔽规则（用户经设置页手建的同番号 hide 规则同样命中）。 */
export function findBlockRule(rules: KeywordFilterRule[] | undefined, videoId: string): KeywordFilterRule | undefined {
    if (!Array.isArray(rules)) return undefined;
    return rules.find(rule => rule?.keyword === videoId && rule?.action === 'hide' && rule?.enabled !== false);
}

function upsertBlockRule(rules: KeywordFilterRule[], videoId: string): KeywordFilterRule[] {
    if (findBlockRule(rules, videoId)) return rules;
    return [...rules, createBlockRule(videoId)];
}

function removeBlockRule(rules: KeywordFilterRule[], videoId: string): KeywordFilterRule[] {
    return rules.filter(rule => !(rule?.keyword === videoId && rule?.action === 'hide'));
}

export interface DetailStateButtonsController {
    /** 页面更新入口：详情页且门控开 → 渲染/刷新；否则撤除。 */
    update(page?: SitePage | null): void;
    /** 设置代际更新（installer reconfigure）：门控关闭即撤除。 */
    configure(next: ExtensionSettings): void;
    dispose(): void;
}

export interface DetailStateButtonsOptions {
    /** 站点 id（installer ctx 透传；仅日志与注释口径用）。 */
    siteId?: string;
    /** 初始设置代际（installer create 传入）。 */
    settings?: ExtensionSettings | null;
    deps?: Partial<DetailStateButtonsDeps>;
}

/**
 * 创建详情页四状态按钮控制器。
 * 挂载宿主：详情标题行之后——适配器 bindings 的 badgeHost（JavBus `.container > h3`、
 * JAVLibrary `.video_title`、AVMOO `h1`）；无绑定页时按 TITLE_ROW_SELECTORS DOM 兜底。
 */
export function createDetailStateButtonsController(options: DetailStateButtonsOptions = {}): DetailStateButtonsController {
    const deps: DetailStateButtonsDeps = { ...defaultDeps, ...(options.deps || {}) };
    let settings: ExtensionSettings | null = options.settings ?? STATE.settings;
    let lastPage: SitePage | null | undefined;
    let videoId: string | null = null;
    let record: VideoRecord | null = null;
    let containerElement: HTMLElement | null = null;

    /** 门控：主开关 + 子开关（与「影片页收藏与评分」同键）；关 → 撤除。 */
    const gateOpen = (): boolean => isVideoEnhancementSubOn(settings, 'enableVideoFavoriteRating');

    const teardown = (): void => {
        containerElement?.remove();
        containerElement = null;
        record = null;
        videoId = null;
    };

    /** 标题行宿主：优先适配器声明的 badgeHost，DOM 兜底按选择器表。 */
    const findTitleRow = (): HTMLElement | null => {
        const page = lastPage;
        if (page && page.snapshot.kind === 'detail') {
            const movie = page.snapshot.movies[0];
            const binding = page.bindings?.movies?.find(item => item.ref === movie?.ref) ?? page.bindings?.movies?.[0];
            const host = binding?.badgeHost ?? binding?.root;
            if (host instanceof HTMLElement && host.isConnected) return host;
        }
        for (const selector of TITLE_ROW_SELECTORS) {
            const element = document.querySelector<HTMLElement>(selector);
            if (element?.isConnected) return element;
        }
        return null;
    };

    /** 番号：详情页快照 code.normalized 优先，回退 externalId，再回退页面提取。 */
    const resolveVideoId = (): string | null => {
        const page = lastPage;
        if (page && page.snapshot.kind === 'detail') {
            const movie = page.snapshot.movies[0];
            const fromSnapshot = movie?.code?.normalized || movie?.ref?.externalId;
            if (fromSnapshot) return fromSnapshot;
        }
        return extractPageVideoId();
    };

    /** 渲染/刷新按钮行：容器存在则就地更新态，否则新建并插到标题行之后。 */
    const render = (): void => {
        if (!videoId) return;
        const anchor = findTitleRow();
        if (!anchor?.parentElement) {
            containerElement?.remove();
            containerElement = null;
            return;
        }
        ensureStyles();
        let container = document.getElementById(CONTAINER_ID) as HTMLElement | null;
        if (!container) {
            container = document.createElement('div');
            container.id = CONTAINER_ID;
            container.className = 'jdb-detail-state-buttons';
            container.setAttribute('role', 'group');
            container.setAttribute('aria-label', '影片状态快捷标记');
            for (const spec of DETAIL_STATE_SPECS) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = `jdb-detail-state-btn jdb-detail-state-${spec.key}`;
                button.dataset.state = spec.key;
                button.textContent = spec.label;
                button.addEventListener('click', () => { void handleClick(spec.key); });
                container.appendChild(button);
            }
        }
        containerElement = container;
        // 宿主锚点变化（站内路由重排）时把容器移到最新标题行之后。
        if (anchor.nextSibling !== container) {
            anchor.parentElement.insertBefore(container, anchor.nextSibling);
        }
        syncButtons();
    };

    /** 按当前记录/设置同步四枚按钮的开关态（开=状态色填充白字，关=白底描边墨字）。 */
    const syncButtons = (): void => {
        if (!containerElement || !videoId) return;
        const states = computeStates();
        for (const spec of DETAIL_STATE_SPECS) {
            const button = containerElement.querySelector<HTMLElement>(`.jdb-detail-state-btn[data-state="${spec.key}"]`);
            if (!button) continue;
            const on = states[spec.key];
            button.classList.toggle('is-on', on);
            button.setAttribute('aria-pressed', String(on));
            button.title = on ? spec.titleOn : spec.titleOff;
            if (on) {
                button.style.background = spec.onColor;
                button.style.borderColor = spec.onColor;
                button.style.color = '#FFFFFF';
            } else {
                button.style.background = '';
                button.style.borderColor = '';
                button.style.color = '';
            }
        }
    };

    /** 四状态当前值：三维读记录字段，屏蔽读 settings 黑名单规则。 */
    const computeStates = (): Record<DetailStateKey, boolean> => {
        const settingsCache = settings;
        const keywordRules = (settingsCache?.contentFilter as { keywordRules?: KeywordFilterRule[] } | undefined)?.keywordRules;
        return {
            block: Boolean(findBlockRule(keywordRules, videoId || '')),
            favorite: record?.isFavorite === true,
            downloaded: typeof record?.downloadedAt === 'number' && record.downloadedAt > 0,
            viewed: record?.status === 'viewed',
        };
    };

    /** 点击写入：屏蔽走 settings 规则；其余走番号库记录（读旧值合并后写回）。 */
    const handleClick = async (key: DetailStateKey): Promise<void> => {
        if (!videoId) return;
        const states = computeStates();
        const on = !states[key];
        try {
            if (key === 'block') {
                await deps.writeBlockRules(videoId, on);
                settings = await deps.readSettings();
                syncButtons();
                showToast(on ? `已屏蔽 ${videoId}（列表页隐藏）` : `已取消屏蔽 ${videoId}`, 'success');
                return;
            }
            const now = Date.now();
            const previous = record || (await deps.readRecord(videoId));
            const next: VideoRecord = {
                ...(previous || {}),
                id: videoId,
                title: previous?.title || findTitleRow()?.textContent?.trim() || videoId,
                // 无旧记录时按「已浏览」建档（与 favoriteRating 建档口径一致），状态随后按按钮目标覆盖。
                status: previous?.status ?? 'browsed',
                tags: previous?.tags || [],
                createdAt: previous?.createdAt || now,
                updatedAt: now,
            };
            if (key === 'viewed') {
                next.status = on ? 'viewed' : 'untracked';
            } else if (key === 'favorite') {
                next.isFavorite = on;
                next.favoritedAt = on ? now : undefined;
            } else {
                next.downloadedAt = on ? now : undefined;
            }
            const written = await deps.writeRecord(next);
            if (!written) return;
            record = next;
            deps.onRecordUpdated(next);
            syncButtons();
            showToast(stateToastText(key, on), 'success');
        } catch (error) {
            log('[DetailStateButtons] write failed:', error);
            showToast('操作失败，请重试', 'error');
        }
    };

    /** 门控 + 番号 + 渲染的统一重同步（update/configure 共用）：门控关即撤除。 */
    const resync = (): void => {
        if (!gateOpen()) {
            teardown();
            return;
        }
        const nextVideoId = resolveVideoId();
        if (!nextVideoId) {
            containerElement?.remove();
            containerElement = null;
            record = null;
            return;
        }
        if (videoId !== nextVideoId) {
            record = null; // 路由已切换：旧番号记录作废，待新番号加载
        }
        videoId = nextVideoId;
        render();
        // 记录异步加载；先渲染按钮（全关态），记录到达后就地刷新开关态。
        const currentId = videoId;
        void deps.readRecord(currentId).then((loaded) => {
            if (videoId !== currentId) return; // 路由已切换：丢弃过期结果
            record = loaded || null;
            syncButtons();
        }).catch((error) => {
            log('[DetailStateButtons] load record failed:', error);
        });
    };

    return {
        update(page?: SitePage | null): void {
            lastPage = page ?? lastPage;
            settings = STATE.settings || settings;
            resync();
        },
        configure(next: ExtensionSettings): void {
            settings = next;
            resync();
        },
        dispose(): void {
            teardown();
            lastPage = undefined;
        },
    };
}

/** 用户可见提示文案（产品口吻；与收藏/状态快捷既有文案同族）。 */
function stateToastText(key: DetailStateKey, on: boolean): string {
    if (key === 'viewed') return on ? '已标记为已看' : '已取消已看标记';
    if (key === 'favorite') return on ? '已添加到收藏' : '已取消收藏';
    return on ? '已标记为已下载' : '已取消已下载标记';
}

/** 番号提取（页面 URL/标题；与 favoriteRating 同工具，保持同页同番号）。 */
function extractPageVideoId(): string | null {
    const urlMatch = window.location.pathname.match(/\/v\/([^\/]+)/);
    if (urlMatch?.[1]) return urlMatch[1];
    const strong = document.querySelector<HTMLElement>('h2.title.is-4 strong:first-child, .container > h3, .video_title, h1');
    const text = strong?.textContent?.trim() || '';
    return getFirstVideoCodeFromText(text)?.display ?? null;
}

/** 样式单次注入（与 statusQuickActions 同模式）：胶囊圆角、开/关两态。 */
function ensureStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
        .jdb-detail-state-buttons {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 10px;
            margin: 10px 0 4px;
        }

        .jdb-detail-state-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            padding: 6px 14px;
            border: 1px solid #d9d9d9;
            border-radius: 999px;
            background: #FFFFFF;
            color: #363636;
            font-size: 13px;
            line-height: 1.4;
            cursor: pointer;
            transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
        }

        .jdb-detail-state-btn:hover {
            border-color: #b5b5b5;
        }
    `;
    document.head.appendChild(style);
}