/**
 * @file statusManager.ts
 * @description statusManager
 * @module features/videoStatus
 */
// src/features/videoStatus/statusManager.ts

import { VIDEO_STATUS } from '../../utils/config';
import { STATE, log, currentFaviconState, currentTitleStatus, setCurrentFaviconState, setCurrentTitleStatus, suspendEarlyFaviconSync } from '../contentState';
import { extractVideoIdFromPage } from '../../platform/browser';
import { setFavicon } from '../../platform/browser/domUtils';
import { isStatusFaviconEnabled } from '../../shared/utils/basicParityGates';
import { isStatusTitleSuffixEnabled } from '../../shared/utils/builtinPromoteGates';
import {
    statusFaviconStateFor,
    statusFaviconUrlFor,
    type StatusFaviconDisplayState,
} from './statusFavicon';
import {
    getStatusFaviconOverlay,
    subscribeStatusFaviconOverlay,
} from './statusFaviconOverlay';

// 缓存视频ID，避免重复提取
let cachedVideoId: string | null = null;
let lastPathname: string = '';
// 最近一次显式同步的记录状态；undefined 表示尚未同步过，需要时再按当前记录读取
let faviconBaseStatus: string | null | undefined;

// 标题兜底重写定时器句柄：此前为裸 setTimeout（100ms），句柄即抛——用例拆环境后
// 迟到触发时无法从任何路径取消，回调里的裸 document 访问直接 ReferenceError。
// 收编为模块级可变引用，所有撤销入口统一走 clearPendingTitleRetry（既有剥离/重贴路径）。
let titleRetryTimer: ReturnType<typeof setTimeout> | null = null;

function clearPendingTitleRetry(): void {
    if (titleRetryTimer !== null) {
        clearTimeout(titleRetryTimer);
        titleRetryTimer = null;
    }
}

// --- Status Check and Visual Feedback ---

export function checkAndUpdateVideoStatus(): void {
    // 只在视频详情页执行
    if (!window.location.pathname.startsWith('/v/')) {
        return;
    }

    // 如果路径改变了，清除缓存
    if (window.location.pathname !== lastPathname) {
        cachedVideoId = null;
        lastPathname = window.location.pathname;
    }

    // 使用缓存的视频ID，避免重复提取
    if (!cachedVideoId) {
        cachedVideoId = extractVideoIdFromPage();
        if (!cachedVideoId) {
            return;
        }
    }

    const videoId = cachedVideoId;

    const record = STATE.records[videoId];
    const isRecorded = !!record;

    // 初始状态同步完成前，跳过 favicon 的早期回显，避免在最终确认前提前切换图标
    if (!suspendEarlyFaviconSync) {
        updateFaviconForStatus(isRecorded ? record.status : null);
    }

    // 更新页面标题（只在需要时）
    if (isRecorded) {
        updatePageTitleWithStatus(videoId, record.status);
    } else {
        // 如果没有记录，确保标题没有状态标记
        clearPendingTitleRetry(); // 无记录还原同属销毁路径：撤销待触发的兜底重写
        if (currentTitleStatus !== null) {
            const currentTitle = document.title;
            if (currentTitle.includes('[已观看]') || currentTitle.includes('[我想看]') || currentTitle.includes('[已浏览]')) {
                const cleanTitle = currentTitle.replace(/ \[.*?\]$/, '');
                if (cleanTitle !== currentTitle) {
                    log(`Removing status from title: "${currentTitle}" -> "${cleanTitle}"`);
                    document.title = cleanTitle;
                    setCurrentTitleStatus(null);
                }
            }
        }
    }
}

function readCurrentRecordStatus(): string | null | undefined {
    const videoId = cachedVideoId || extractVideoIdFromPage();
    if (!videoId) return undefined;
    const record = STATE.records[videoId];
    return record ? record.status : null;
}

function applyFaviconState(): void {
    // 「更换网页图标」开关（增强页可见，默认开=既有行为）：关闭时不动 favicon；
    // 若本标签页此前被扩展改过图标，立即恢复站点原图标后返回。
    if (!isStatusFaviconEnabled(STATE.settings)) {
        if (currentFaviconState && currentFaviconState !== 'original') {
            if (STATE.originalFaviconUrl) {
                log(`Favicon enhancement disabled, restoring original favicon: ${STATE.originalFaviconUrl}`);
                setFavicon(STATE.originalFaviconUrl);
                setCurrentFaviconState('original');
            }
        }
        return;
    }

    // 推送临时态优先于记录状态；临时态结束即回到记录状态图标
    const overlay = getStatusFaviconOverlay();
    const baseStatus = faviconBaseStatus !== undefined
        ? faviconBaseStatus
        : (readCurrentRecordStatus() ?? null);
    const targetState: StatusFaviconDisplayState = overlay ?? statusFaviconStateFor(baseStatus);

    // 如果状态没有改变，跳过设置
    if (currentFaviconState === targetState) {
        return;
    }

    if (targetState === 'original') {
        // 恢复原始favicon
        if (STATE.originalFaviconUrl) {
            log(`Restoring original favicon: ${STATE.originalFaviconUrl}`);
            setFavicon(STATE.originalFaviconUrl);
            setCurrentFaviconState('original');
        } else {
            log('No original favicon URL to restore');
        }
        return;
    }

    // 基于状态选择不同图标
    const url = statusFaviconUrlFor(targetState);
    log(`Setting favicon for status '${targetState}': ${url}`);
    setFavicon(url);
    setCurrentFaviconState(targetState);
}

export function updateFaviconForStatus(status: string | null): void {
    faviconBaseStatus = status;
    applyFaviconState();
}

// 推送临时态变化：图标立即跟随；从临时态回到记录状态前先读一次最新记录（如推送成功自动标已看）
subscribeStatusFaviconOverlay((overlay) => {
    if (overlay === null) {
        const latestStatus = readCurrentRecordStatus();
        if (latestStatus !== undefined) faviconBaseStatus = latestStatus;
    }
    applyFaviconState();
});

/**
 * 设置变更后对当前详情页重算一次标签图标：
 * 开→按最新记录状态贴图标；关→恢复站点原图标（updateFaviconForStatus 内部判定）。
 */
export function resyncStatusFaviconForCurrentPage(): void {
    if (!window.location.pathname.startsWith('/v/')) return;
    const videoId = extractVideoIdFromPage();
    if (!videoId) return;
    const record = STATE.records[videoId];
    updateFaviconForStatus(record ? record.status : null);
}

/**
 * 设置变更后对当前详情页重算一次标题后缀：
 * 开→按最新记录状态贴后缀；关→剥离本轮已贴的后缀（updatePageTitleWithStatus 内部判定）。
 */
export function resyncStatusTitleForCurrentPage(): void {
    if (!window.location.pathname.startsWith('/v/')) return;
    const videoId = extractVideoIdFromPage();
    if (!videoId) return;
    const record = STATE.records[videoId];
    if (record && record.status) {
        updatePageTitleWithStatus(videoId, record.status);
    } else if (currentTitleStatus !== null) {
        clearPendingTitleRetry(); // 同上：剥离后缀前撤销待触发的兜底重写
        document.title = document.title.replace(/ \[.*?\]$/, '');
        setCurrentTitleStatus(null);
    }
}

export function updatePageTitleWithStatus(_videoId: string, status: string): void {
    // 「标签页标题状态后缀」门控（内置升格 2026-11-19）：关=不贴后缀，本轮已贴的剥离还原。
    if (!isStatusTitleSuffixEnabled(STATE.settings)) {
        // 关闸剥离属既有销毁路径：待触发的兜底重写一并撤销，防止旧后缀 100ms 后回写
        clearPendingTitleRetry();
        if (currentTitleStatus !== null) {
            document.title = document.title.replace(/ \[.*?\]$/, '');
            setCurrentTitleStatus(null);
        }
        return;
    }

    // 如果状态没有改变，跳过设置
    if (currentTitleStatus === status) {
        return;
    }

    const originalTitle = document.title.replace(/ \[.*?\]$/, ''); // 移除之前的状态标记
    let statusText = '';

    switch (status) {
        case VIDEO_STATUS.VIEWED:
            statusText = '[已观看]';
            break;
        case VIDEO_STATUS.WANT:
            statusText = '[我想看]';
            break;
        case VIDEO_STATUS.BROWSED:
            statusText = '[已浏览]';
            break;
        case VIDEO_STATUS.UNTRACKED:
            statusText = '';
            break;
    }

    if (statusText) {
        const newTitle = `${originalTitle} ${statusText}`;
        log(`Updating page title from "${document.title}" to "${newTitle}"`);
        document.title = newTitle;
        setCurrentTitleStatus(status);

        // 确保标题真的被设置了
        clearPendingTitleRetry(); // 换状态重贴时先撤销上一枚待触发兜底，保证最后一次写入生效
        titleRetryTimer = setTimeout(() => {
            // 存活判定：句柄已收编但拆环境时仍可能有已排队回调迟到执行（vitest teardown 与
            // 真定时器竞态），document 不在了直接早退，杜绝裸访问 ReferenceError。
            if (typeof document === 'undefined') {
                return;
            }
            if (document.title !== newTitle) {
                log(`Title not set correctly, retrying...`);
                document.title = newTitle;
            }
            titleRetryTimer = null;
        }, 100);
    }
}

/**
 * 判断详情页状态轮询的签名是否处于"可停止的稳定态"。
 *
 * 背景：轮询停止条件为"签名连续 3 次稳定且签名不含 'null'"。但当影片记录为
 * untracked（或页面标题无状态标记）时，currentTitleStatus 恒为 null，签名会
 * 永远包含 'null'，导致 interval 永不 clearInterval。当当前视频已有记录
 * （initialSync 已提交）时，记录查询已是权威结果，此时签名中的 'null'
 * 属于"最终无标记"的稳定状态，同样允许在连续稳定后停止轮询。
 */
export function isStatusPollingSignatureStoppable(signature: string, hasSettledRecord: boolean): boolean {
    return signature.includes('null') === false || hasSettledRecord;
}
