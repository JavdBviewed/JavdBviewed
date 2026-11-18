/**
 * @file titleTranslation.ts
 * @description 智能标题翻译 installer（WP-B2 #14）：JavBus/MissAV 详情页标题注入翻译。
 *              注入点取适配器 binding 标题宿主（JavBus .container>h3 / MissAV h1），原文取快照标题字段
 *              （已去番号前缀）；翻译服务与配置层逐字跟 JavDB 口径（defaultDataAggregator，站点无关），
 *              DOM 契约复用遗留 .enhanced-translation 结构。差异：replace 模式保留番号前缀
 *              （两站标题宿主含「番号 标题」，JavDB .current-title 为纯标题无前缀问题），并在宿主打
 *              data-jdb-title-translated 戳做自我回声防护——session 内建 pageObservation 会观察我方
 *              注入引发的 DOM 变更并重 parse，replace 后快照标题=译文回声，若无戳识别将形成
 *              无限「重译-重注入」循环；append 模式不污染宿主文本天然收敛。
 *              AI 前置校验读 settings.ai（与遗留渲染端同文案），失败/缺条件按题去重防请求风暴。
 *              JavDB 侧由遗留 videoDetail/enhancer 链路承担，本 installer 不在 javdb 装配（assembleOn）。
 * @module apps/content/installers
 */
import { defaultDataAggregator } from '../../../features/dataAggregator';
import { showToast } from '../../../platform/browser/toast';
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementHandle, EnhancementInstaller } from './types';

const TRANSLATION_TTL_MS = 24 * 60 * 60 * 1000;
const NODE_CLASS = 'enhanced-translation';
/** replace 模式在标题宿主上的译文戳：识别 pageObservation 重 parse 产生的「自我回声」快照 */
const ECHO_ATTR = 'data-jdb-title-translated';

interface TranslateResponse {
    success?: boolean;
    error?: string;
    data?: { translatedText?: string; service?: string };
}

interface AppliedState {
    host: HTMLElement;
    original: string;
    mode: string;
    node?: HTMLElement;
    savedText?: string;
}

function applyTranslatorConfig(settings: ExtensionSettings): void {
    const enableTranslation = !!settings.dataEnhancement?.enableTranslation;
    const provider = settings.translation?.provider || 'traditional';
    defaultDataAggregator.updateConfig({
        sources: {
            blogJav: { enabled: false, baseUrl: 'https://blogjav.net', timeout: 8000, maxRetries: 1 },
            javLibrary: { enabled: false, baseUrl: 'https://www.javlibrary.com', timeout: 8000, maxRetries: 1 },
            translator: {
                enabled: (provider === 'traditional') && enableTranslation === true,
                service: settings.translation?.traditional?.service || 'google',
                apiKey: settings.translation?.traditional?.apiKey || '',
                timeout: 5000,
                maxRetries: 1,
                sourceLanguage: settings.translation?.traditional?.sourceLanguage || 'ja',
                targetLanguage: settings.translation?.traditional?.targetLanguage || 'zh-CN',
            },
            javStore: { enabled: false, baseUrl: '', timeout: 10000 },
            javSpyl: { enabled: false, baseUrl: '', timeout: 10000 },
            dmm: { enabled: false, baseUrl: '', timeout: 10000 },
            fc2: { enabled: false, baseUrl: '', timeout: 10000 },
        },
    } as any);
    if (provider === 'ai' && enableTranslation) {
        defaultDataAggregator.updateAITranslatorConfig({
            enabled: true,
            useGlobalModel: true,
            timeout: 30000,
            maxRetries: 2,
            sourceLanguage: 'ja',
            targetLanguage: 'zh-CN',
        } as any);
    }
}

function createTitleTranslationHandle(initialSettings: ExtensionSettings): EnhancementHandle {
    let settings = initialSettings;
    let lastPage: SitePage | undefined;
    let applied: AppliedState | undefined;
    // 在途/已提示去重：readCurrentPage 一次读取会双 update（onPage + 直调），同一 tick 内两次 render 均早于
    // 首个 await 完成，清空式去重会被双 update 击穿（重复请求）；故按句柄生命周期保留，请求结束即移除允许重试。
    const inFlight = new Set<string>();
    const toasted = new Set<string>();
    let generation = 0;
    const cache = new Map<string, { translated: string; ts: number }>();

    function currentTitleEnabled(): boolean {
        const targets = settings.translation?.targets;
        return targets ? targets.currentTitle !== false : true;
    }

    function aiPreflight(): string | null {
        const ai = settings.ai;
        if (!ai?.enabled) return '标题翻译失败：AI 功能未启用，请在"AI 设置"中开启';
        if (!ai.apiKey) return '标题翻译失败：未配置 API Key，请在"AI 设置"中填写';
        if (!ai.selectedModel) return '标题翻译失败：未选择模型，请在"AI 设置"中选择模型';
        return null;
    }

    function restore(): void {
        if (!applied) return;
        const { host, mode, node, savedText } = applied;
        if (host.isConnected) {
            if (mode === 'replace') {
                if (typeof savedText === 'string') host.textContent = savedText;
                host.removeAttribute(ECHO_ATTR);
            } else {
                node?.remove();
            }
        }
        applied = undefined;
    }

    function createContainer(original: string, translated: string): HTMLElement {
        const container = document.createElement('div');
        container.className = NODE_CLASS;
        container.setAttribute('data-original-title', original);
        container.setAttribute('data-translation-state', 'done');
        const label = document.createElement('div');
        label.setAttribute('data-translation-label', '');
        label.textContent = '中文翻译';
        const content = document.createElement('div');
        content.setAttribute('data-translation-content', '');
        content.textContent = translated;
        container.appendChild(label);
        container.appendChild(content);
        return container;
    }

    function inject(host: HTMLElement, original: string, translated: string, code?: string): void {
        const mode = settings.translation?.displayMode || 'append';
        if (applied && (applied.host !== host || applied.mode !== mode)) restore();
        if (mode === 'replace') {
            const nextText = `${code ? `${code} ` : ''}${translated}`;
            if (applied && applied.host === host) {
                host.textContent = nextText;
                host.setAttribute(ECHO_ATTR, translated);
                applied.original = original;
                return;
            }
            const savedText = host.textContent || '';
            host.textContent = nextText;
            host.setAttribute(ECHO_ATTR, translated);
            applied = { host, original, mode, savedText };
            return;
        }
        const existing = applied && applied.host === host ? applied.node : undefined;
        if (existing?.isConnected) {
            existing.querySelector('[data-translation-content]')!.textContent = translated;
            existing.setAttribute('data-original-title', original);
            applied = { host, original, mode, node: existing };
            return;
        }
        host.parentElement?.querySelector(`.${NODE_CLASS}`)?.remove();
        const node = createContainer(original, translated);
        host.parentElement?.insertBefore(node, host.nextSibling);
        applied = { host, original, mode, node };
    }

    async function render(page: SitePage): Promise<void> {
        if (page.snapshot.kind !== 'detail' || !settings.dataEnhancement?.enableTranslation || !currentTitleEnabled()) {
            generation++;
            restore();
            return;
        }
        const movie = page.snapshot.movies?.[0];
        let original = movie?.title?.value?.trim() || '';
        if (!original || !movie) { generation++; restore(); return; }
        const host = (page.bindings?.movies?.find(b => b.ref === movie.ref)?.badgeHost ?? page.bindings?.movies?.[0]?.badgeHost) as HTMLElement | undefined;
        if (!host) { generation++; restore(); return; }
        // 自我回声防护：replace 注入污染宿主文本后，pageObservation 重 parse 的快照标题即我方译文；
        // 戳记一致则视为无变化，直接结束本轮（避免「重译→重注入」无限循环）。
        const echo = host.getAttribute(ECHO_ATTR);
        if (echo && echo === original) {
            if (applied && applied.host === host && applied.mode === 'replace') return;
            // 句柄重启等异常态：以当前显示文本重建 applied（无原文可恢复，仅停止循环）
            applied = { host, original, mode: 'replace', savedText: host.textContent || '' };
            return;
        }
        const mode = settings.translation?.displayMode || 'append';
        const provider = settings.translation?.provider || 'traditional';
        if (applied && applied.host === host && applied.original === original && applied.mode === mode) return;
        // 同宿主换片（SPA 路由改标题）：先撤销旧注入再走新译流程，savedText 才不含旧译文
        if (applied && applied.host === host) restore();
        const cacheKey = `${provider}:${original}`;
        const cached = cache.get(cacheKey);
        if (cached && Date.now() - cached.ts < TRANSLATION_TTL_MS) { inject(host, original, cached.translated, movie.code?.normalized); return; }
        if (provider === 'ai') {
            const reason = aiPreflight();
            if (reason) {
                if (!toasted.has(cacheKey)) { toasted.add(cacheKey); showToast(reason, 'error'); }
                return;
            }
        }
        if (inFlight.has(cacheKey)) return;
        inFlight.add(cacheKey);
        const gen = ++generation;
        try {
            const resp: TranslateResponse = provider === 'ai'
                ? await defaultDataAggregator.translateTextWithAI(original)
                : await defaultDataAggregator.translateText(original);
            if (gen !== generation || !host.isConnected) return;
            const translated = resp?.success ? resp.data?.translatedText : undefined;
            if (!translated) {
                if (!toasted.has(cacheKey)) { toasted.add(cacheKey); showToast(`标题翻译失败：${resp?.error || '翻译失败'}`, 'error'); }
                return;
            }
            cache.set(cacheKey, { translated, ts: Date.now() });
            inject(host, original, translated, movie.code?.normalized);
        } catch (error) {
            if (gen !== generation) return;
            if (!toasted.has(cacheKey)) { toasted.add(cacheKey); showToast(`标题翻译失败：${error instanceof Error ? error.message : '翻译失败'}`, 'error'); }
        } finally {
            inFlight.delete(cacheKey);
        }
    }

    return {
        update: (page: SitePage) => { lastPage = page; void render(page); },
        reconfigure: (next: ExtensionSettings) => {
            settings = next;
            applyTranslatorConfig(next);
            if (lastPage) void render(lastPage); else restore();
        },
        dispose: () => { lastPage = undefined; generation++; restore(); },
    };
}

export const titleTranslationInstaller: EnhancementInstaller = {
    id: 'titleTranslation',
    features: [
        { feature: '智能标题翻译', sites: ['javbus', 'missav'], note: '详情页标题翻译注入（binding 标题宿主，DOM 契约复用遗留 .enhanced-translation；replace 模式保留番号前缀并打自我回声戳）；翻译配置层跟 JavDB 口径；JavDB 侧由遗留 videoDetail/enhancer 链路承担' },
    ],
    gatedByDetailMaster: true,
    assembleOn: ['javbus', 'missav'],
    create(_ctx, settings) {
        applyTranslatorConfig(settings);
        return createTitleTranslationHandle(settings);
    },
};
