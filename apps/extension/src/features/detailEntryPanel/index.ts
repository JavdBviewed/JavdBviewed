/**
 * @file index.ts
 * @description 详情页外部入口面板 runtime（WP-B）：JavBus/MissAV 详情按番号语义挂载
 *              「在线可看」探测入口（复用 OnlineAvailabilityManager 探测/缓存/双版本链，
 *              mountForVideo 注入锚点走适配器 bindings，G1 点击触发零首帧请求）、
 *              外部搜索/字幕搜索入口（复用 renderDetailSearchLinks）；
 *              123AV 番号页（P1-d）另按 enableFC2Breaker 子闸挂「FC2 弹窗」入口，
 *              点击以提取番号调用 fc2Breaker 的打开入口 showFC2Dialog。
 *              JavDB 老链路（onlineAvailability 自动初始化 + pageHandler.renderDetailSearchLinks）
 *              不经本模块，行为逐字不变；锚点只取 bindings（R1），不新造样式体系（仅本容器布局）。
 * @module features/detailEntryPanel
 */
import type { ExtensionSettings } from '../../types';
import { AV123_SITE_ID, type SitePage } from '../siteSupport';
import { renderDetailSearchLinks } from '../externalSearch';
import type { DetailSearchInsertionTarget } from '../externalSearch';
import {
    applyOnlineAvailabilitySitePreferences,
    DEFAULT_ONLINE_AVAILABILITY_SITES,
    onlineAvailabilityManager,
} from '../onlineAvailability';
import { isVideoEnhancementSubOn } from '../videoDetail/videoEnhancementGate';

const MOUNT_HOST_ID = 'jdb-detail-entry-panel';
const MOUNT_HOST_CLASS = 'jdb-detail-entry-panel';
const MOUNT_STYLES_ID = 'jdb-detail-entry-panel-styles';
const ONLINE_PANEL_ID = 'jdb-online-availability-panel';
/** 123AV「FC2 弹窗」入口容器 id（P1-d）；面板均挂在本容器内，撤除按 id 防御清理。 */
const FC2_ENTRY_ID = 'jdb-fc2-entry-panel';

export interface DetailEntryPanelController {
    update(page: SitePage): void;
    configure(next: ExtensionSettings): void;
    dispose(): void;
}

export function createDetailEntryPanelController(initialSettings: ExtensionSettings): DetailEntryPanelController {
    let settings = initialSettings;
    let lastPage: SitePage | null = null;

    const host = (): HTMLElement | null => document.getElementById(MOUNT_HOST_ID);

    const teardown = (): void => {
        host()?.remove();
        // 面板均挂载在本容器内；防御性再按 id 清一次（同 tab 内本 runtime 是唯一宿主）。
        document.getElementById('jdb-external-search-panel')?.remove();
        document.getElementById('jdb-subtitle-search-panel')?.remove();
        document.getElementById(FC2_ENTRY_ID)?.remove();
        onlineAvailabilityManager.setInjectionTargetProvider(null);
        onlineAvailabilityManager.destroy();
    };

    const ensureHost = (root: Element): HTMLElement | null => {
        if (!root.isConnected) return null;
        const existing = host();
        if (existing) {
            if (existing.parentNode === root) return existing;
            existing.remove();
        }
        injectStyles();
        const mount = document.createElement('div');
        mount.id = MOUNT_HOST_ID;
        mount.className = MOUNT_HOST_CLASS;
        root.appendChild(mount);
        return mount;
    };

    const applyOnlineConfig = (): void => {
        const videoEnhancement = settings.videoEnhancement ?? {};
        onlineAvailabilityManager.updateConfig({
            enabled: true,
            autoCheck: false,
            showUnavailable: videoEnhancement.showOnlineAvailabilityFailures === true,
            timeoutMs: Number(videoEnhancement.onlineAvailabilityTimeoutMs || 8000),
            sites: applyOnlineAvailabilitySitePreferences(DEFAULT_ONLINE_AVAILABILITY_SITES, videoEnhancement.onlineAvailabilitySites),
        });
    };

    /** 「FC2 弹窗」入口（123AV 番号页）：按钮样式族沿用面板既有 Bulma 类，
     *  新站点无宿主样式表时降级为普通按钮（与容器降级策略一致，不设颜色）。 */
    const renderFc2Entry = (mount: HTMLElement, videoId: string, url: string): void => {
        document.getElementById(FC2_ENTRY_ID)?.remove(); // 设置变更重挂时先撤旧节点
        const panel = document.createElement('div');
        panel.id = FC2_ENTRY_ID;
        panel.className = 'panel-block jdb-fc2-entry';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button is-light is-small jdb-fc2-entry-open';
        button.textContent = 'FC2 弹窗';
        button.addEventListener('click', () => { void openFc2Dialog(videoId, url); });
        panel.appendChild(button);
        mount.appendChild(panel);
    };

    /** 打开 FC2 弹窗：movieId/carNum 同取归一番号（JavDB API 按番号取数），url 为来源页地址。 */
    const openFc2Dialog = async (videoId: string, url: string): Promise<void> => {
        const { fc2BreakerService } = await import('../fc2Breaker');
        await fc2BreakerService.showFC2Dialog(videoId, videoId, url);
    };

    return {
        update(page: SitePage): void {
            lastPage = page;
            const entryOn = isVideoEnhancementSubOn(settings, 'enableExternalEntryPanel');
            if (page.snapshot.kind !== 'detail' || !entryOn) {
                teardown();
                return;
            }

            const movie = page.snapshot.movies[0];
            const root = page.bindings.movies.find(binding => binding.ref === movie.ref)?.root
                ?? page.bindings.movies[0]?.root;
            if (!root) {
                teardown();
                return;
            }
            // 番号语义：适配器快照 code.normalized 优先，缺省回退详情 URL 主标识（MissAV 番号字段可缺）。
            const videoId = movie.code?.normalized || movie.ref.externalId || '';

            const mount = ensureHost(root);
            if (!mount) {
                teardown();
                return;
            }

            if (isVideoEnhancementSubOn(settings, 'enableOnlineAvailability') && videoId) {
                onlineAvailabilityManager.setInjectionTargetProvider(() => {
                    const current = host();
                    return current?.isConnected ? { parent: current, before: null } : null;
                });
                applyOnlineConfig();
                onlineAvailabilityManager.mountForVideo(videoId);
            } else {
                onlineAvailabilityManager.setInjectionTargetProvider(null);
                onlineAvailabilityManager.destroy();
            }

            // 123AV 番号页专属入口：番号取自适配器快照（URL 段归一优先、标题回退），
            // 非番号页（搜索/首页，快照非 detail 或番号缺失）不出入口；子闸关闭即撤除。
            // 宿主容器跨设置代际复用，故闸关时显式移除旧入口节点。
            const fc2EntryOn = page.snapshot.context.siteId === AV123_SITE_ID
                && videoId !== '' && movie.code?.normalized !== undefined
                && isVideoEnhancementSubOn(settings, 'enableFC2Breaker');
            if (fc2EntryOn) {
                renderFc2Entry(mount, videoId, movie.url);
            } else {
                document.getElementById(FC2_ENTRY_ID)?.remove();
            }

            renderDetailSearchLinks(videoId, settings.searchEngines ?? [], {
                enabled: entryOn,
                showExternalSearch: isVideoEnhancementSubOn(settings, 'enableExternalSearch'),
                showSubtitleSearch: isVideoEnhancementSubOn(settings, 'enableSubtitleSearch'),
                insertionTarget: (): DetailSearchInsertionTarget | null => {
                    const current = host();
                    // 在线可看面板先挂本容器；搜索/字幕面板追加其后（before=null → 末尾追加）。
                    if (!current?.isConnected) return null;
                    return { parent: current, before: null };
                },
            });
        },

        configure(next: ExtensionSettings): void {
            settings = next;
            if (lastPage) this.update(lastPage);
        },

        dispose(): void {
            teardown();
            lastPage = null;
        },
    };
}

function injectStyles(): void {
    if (document.getElementById(MOUNT_STYLES_ID)) return;
    const style = document.createElement('style');
    style.id = MOUNT_STYLES_ID;
    // 仅本容器纵向排布；面板内部结构/类名复用 JavDB 既有 detailSearchStyles 与宿主 Bulma 类，
    // 新站点无宿主样式表时降级为普通块/行内元素——不新造样式体系，不设颜色。
    style.textContent = `
.jdb-detail-entry-panel {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.4rem;
  margin-top: 0.75rem;
}
`;
    document.head.appendChild(style);
}
