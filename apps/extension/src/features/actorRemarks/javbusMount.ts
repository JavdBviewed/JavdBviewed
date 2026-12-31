/**
 * @file javbusMount.ts
 * @description JavBus「演员备注」挂载控制器 —— 演员页（/star/<id>）页头 + 详情页演员链接两处挂徽章。
 *   复用 JavDB 侧同一套查询服务与节点构建器（features/actorRemarks），不新增数据源与样式：
 *   - 备注查询以演员名为键（与 JavDB 演员页 .actor-section-name 文本同口径，服务内 normalizeName 归一）；
 *     库内身份键 javbus:<starId>（actorPageActionsNamespacedId 约定）只服务收藏/拉黑/订阅按钮，不参与备注查询。
 *   - 骨架先行：先插 loading 节点，deadline 内取数后原地 replaceWith（与 javdbContent.runActorRemarksOnActorPage 同构）。
 *   - 挂载位与共存（「并存不遮挡」口径）：
 *     · 演员页（snapshot.kind=actor）：徽章 append 进适配器声明的页头宿主 bindings.actor.host，
 *       与 actorPageActions 按钮容器同宿主、同为流式子元素，横向并排不遮挡；
 *       panel 模式为块级卡片，落在宿主内演员名与按钮之后，不覆盖页头文字。
 *     · 详情页（snapshot.kind=detail）：徽章 insertAdjacentElement('afterend') 到演员锚点之后，
 *       与 detailActorNameMarks 的 🔔 徽章（同为 afterend 行内节点）及链接标记样式（红/绿/title，作用于锚点本身）并存；
 *       幂等靠「锚点后扫描已有备注节点」，不占锚点属性。
 *     · 列表卡无演员解析数据源（javbus 适配器 contentFilterProfile 口径），演员锚点自然不存在，无徽章。
 *   - 门控 = isVideoEnhancementSubOn(settings, 'enableActorRemarks')（主开关+子开关，offByDefault），
 *     与 JavDB 侧同一开关；关=清理已挂节点（含在途取数落地前的撤销，落地时节点已脱离文档即放弃）。
 * @module features/actorRemarks
 */
import { buildActorRemarksNode, cleanActorRemarksNodes, type ActorRemarksMode } from './actorPageEnhancer';
import type { ActorRemarks } from './index';
import { createTaskTimeoutGuard } from '../../platform/tasks/taskTimeoutGuard';
import type { ExtensionSettings } from '../../types';
import type { SitePage } from '../siteSupport/domain/types';

/** 备注查询端口（真机=actorExtraInfoService 单例；测试注入桩）。 */
export interface ActorRemarksQueryPort {
    getActorRemarks(name: string, settings?: ExtensionSettings, deadlineMs?: number): Promise<ActorRemarks | null>;
}

export interface ActorRemarksJavbusDeps {
    siteId: string;
    /** 每次更新前求值：videoEnhancement 主开关 ∧ enableActorRemarks 子开关（设置流热更）。 */
    isEnabled: () => boolean;
    /** 当前设置代际（模式/TTL/超时读取入口；settings-updated 后由 installer 换入新对象）。 */
    getSettings: () => ExtensionSettings;
    service: ActorRemarksQueryPort;
    logger?: (message: string, error?: unknown) => void;
}

export interface ActorRemarksJavbusController {
    update(page: SitePage): void;
    dispose(): void;
}

/** 备注节点选择器（与 cleanActorRemarksNodes 同口径）：inline 类名 + panel id。 */
const REMARKS_NODE_SELECTOR = '.jdb-actor-remarks-inline.actor-page, #enhanced-actor-remarks-actorpage';

function getRemarksMode(settings: ExtensionSettings): ActorRemarksMode {
    const ve: Record<string, unknown> | undefined = settings.videoEnhancement;
    return ve?.actorRemarksMode === 'inline' ? 'inline' : 'panel';
}

function getActorRemarksTaskTimeoutMs(settings: ExtensionSettings): number {
    const ve: Record<string, unknown> | undefined = settings.videoEnhancement;
    const seconds = Number(ve?.actorRemarksTaskTimeoutSeconds);
    if (!Number.isFinite(seconds) || seconds <= 0) return 10000;
    return Math.max(1000, Math.round(seconds * 1000));
}

export function createActorRemarksJavbusMount(deps: ActorRemarksJavbusDeps): ActorRemarksJavbusController {
    const log = deps.logger ?? ((message: string, error?: unknown) => console.debug(`[actorRemarks:${deps.siteId}] ${message}`, error ?? ''));
    let disposed = false;

    /**
     * 取数并落位：loading → success/failure（超时记 timeout）。
     * 节点已脱离文档（页面重解析/开关关清理/在途作废）则放弃，避免在陈旧节点上渲染。
     */
    async function settle(node: HTMLElement, name: string): Promise<void> {
        if (disposed || !node.isConnected) return;
        const settings = deps.getSettings();
        const taskTimeoutMs = getActorRemarksTaskTimeoutMs(settings);
        const mode = getRemarksMode(settings);
        const timeoutGuard = createTaskTimeoutGuard(taskTimeoutMs);
        // 抓取截止时间：给渲染预留 1.5s，下限 2s 保证 wiki 至少有一次完整尝试（与 JavDB 侧一致）
        const fetchDeadlineMs = Math.max(2000, taskTimeoutMs - 1500);
        let data: ActorRemarks | null = null;
        let failureMessage = '';
        try {
            data = await deps.service.getActorRemarks(name, settings, fetchDeadlineMs);
        } catch (e) {
            failureMessage = e instanceof Error ? e.message : String(e);
            log('备注获取失败', e);
        }
        if (disposed || !node.isConnected) return;
        if (!deps.isEnabled()) {
            // 取数期间开关被关：撤除本轮节点（落地前撤销，与「关掉时自己撤干净」同语义）
            cleanActorRemarksNodes();
            return;
        }
        const timedOut = timeoutGuard.isTimedOut();
        node.replaceWith(buildActorRemarksNode({
            mode,
            name,
            phase: timedOut || failureMessage ? 'failure' : 'success',
            data,
            failureMessage: timedOut ? 'timeout' : (failureMessage || undefined),
        }));
    }

    /** 演员页（/star/<id>）页头宿主挂徽章；宿主=bindings.actor.host（与 actorPageActions 按钮同宿主）。 */
    async function renderActorPage(page: SitePage): Promise<void> {
        const host = page.bindings.actor?.host;
        const name = page.bindings.actor?.name?.trim();
        if (!host || !name || !host.isConnected) return;
        // 幂等：宿主内已有备注节点（含上一轮 loading/成功/失败）则跳过
        if (host.querySelector(REMARKS_NODE_SELECTOR)) return;
        const settings = deps.getSettings();
        const node = buildActorRemarksNode({ mode: getRemarksMode(settings), name, phase: 'loading' });
        // 共存：append 进宿主尾部——actorPageActions 按钮容器同为宿主内流式子元素，横向并排不遮挡；
        // panel 模式块级卡片落在演员名与按钮之后，不覆盖页头文字。
        host.appendChild(node);
        await settle(node, name);
    }

    /** 锚点后扫描备注节点（最多 3 个兄弟：detailActorNameMarks 的 🔔 可能插在锚点与徽章之间）。
     *  两种模式都识别：inline=徽章类，panel=块级卡片（仅 id 无类，与 buildActorRemarksNode 同口径）。 */
    function findRemarksSibling(anchor: HTMLAnchorElement): HTMLElement | null {
        let sibling = anchor.nextElementSibling;
        for (let i = 0; i < 3 && sibling !== null; i += 1) {
            if (sibling instanceof HTMLElement && (sibling.classList.contains('jdb-actor-remarks-inline') || sibling.id === 'enhanced-actor-remarks-actorpage')) return sibling;
            sibling = sibling.nextElementSibling;
        }
        return null;
    }

    /** 详情页演员链接挂徽章：消费 movies[0].actors 解析字段，锚点后插入（与 JavDB 详情页 runActorRemarksQuick 同位）。 */
    async function renderDetailAnchors(page: SitePage): Promise<void> {
        if (page.snapshot.kind !== 'detail') return;
        const entities = (page.snapshot.movies[0]?.actors?.value ?? []).filter(entity => entity.ref.kind === 'actor');
        const root = page.bindings.movies[0]?.root;
        if (!root || entities.length === 0) return;
        const settings = deps.getSettings();
        const mode = getRemarksMode(settings);
        const anchors = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'));
        const pending: Array<{ anchor: HTMLAnchorElement; name: string }> = [];
        for (const entity of entities) {
            const name = entity.name?.trim();
            if (!name || !entity.url) continue;
            const anchor = anchors.find(item => item.href === entity.url);
            if (!anchor || !anchor.isConnected) continue;
            // 幂等：锚点后已有备注节点则跳过（🔔 可能在前，扫描最多 3 个兄弟）
            if (findRemarksSibling(anchor)) continue;
            const node = buildActorRemarksNode({ mode, name, phase: 'loading' });
            // 共存：afterend 行内插入——detailActorNameMarks 的 🔔 同为 afterend 行内节点，
            // 链接标记样式（红/绿/title）作用于锚点本身，三者并排不遮挡。
            anchor.insertAdjacentElement('afterend', node);
            pending.push({ anchor, name });
        }
        // 并发取数（服务内按名去重），逐个落位；单锚点节点脱离文档即放弃。
        await Promise.all(pending.map(async ({ anchor, name }) => {
            const node = findRemarksSibling(anchor);
            if (!node) return;
            await settle(node, name);
        }));
    }

    return {
        update(page: SitePage): void {
            if (disposed) return;
            const kind = page.snapshot.kind;
            if (kind !== 'actor' && kind !== 'detail') return;
            if (!deps.isEnabled()) {
                // 关=撤除已挂节点（与页内播放「关掉时入口与播放器一起撤掉」同语义）
                cleanActorRemarksNodes();
                return;
            }
            if (kind === 'actor') void renderActorPage(page);
            else void renderDetailAnchors(page);
        },
        dispose(): void {
            disposed = true;
        },
    };
}