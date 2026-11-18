/**
 * @file actorPageActions.ts
 * @description WP-C2 范围2（矩阵 #25）：非 JavDB 站演员页操作按钮控制器（JavBus 先行）。
 *   在适配器声明的页头宿主（SitePage.bindings.actor.host）注入 收藏/拉黑/订阅 三按钮，
 *   行为对齐 JavDB 遗留 actorEnhancementManager 的本地口径：
 *   - 收藏/拉黑走演员库 actorManager（favorited 缺省=已收藏判定不变）；
 *   - 订阅走 newWorksManager（订阅前演员库必须存在，「已经订阅」竞态吞掉转 info 提示）；
 *   - 库内身份键带站点前缀（`javbus:<starId>`），与 JavDB 裸数字 id 键空间互不重叠（归一口径待拍板）。
 *   不接 JavDB 站点收藏端点（actorSiteCollect 为 JavDB 站专属 POST，JavBus 无对应端点已证）、
 *   不做「扫描新作品」按钮（JavDB 后台任务语义）。R1：本文件不含站点 DOM 选择器，只读写自有类名。
 * @module features/actorEnhancement
 */
import type { SitePage } from '../siteSupport/domain/types';

/** 演员库端口（真机=actorManager 单例；测试注入桩）。只用到四个方法，形状与 ActorManager 一致。 */
export interface ActorLibraryPort {
    getActorById(id: string): Promise<{ id: string; name: string; favorited?: boolean; blacklisted?: boolean } | null>;
    saveActor(record: {
        id: string;
        name: string;
        aliases: string[];
        gender: 'male' | 'female' | 'unknown';
        category: string;
        profileUrl: string;
        createdAt: number;
        updatedAt: number;
    }): Promise<void>;
    setFavorited(id: string, favorited: boolean): Promise<void>;
    setBlacklisted(id: string, blacklisted: boolean): Promise<void>;
}

/** 订阅端口（真机=newWorksManager 单例；测试注入桩）。 */
export interface ActorSubscriptionPort {
    getSubscriptions(): Promise<Array<{ actorId: string }>>;
    addSubscription(actorId: string): Promise<void>;
    removeSubscription(actorId: string): Promise<void>;
}

export interface ActorPageActionsDeps {
    siteId: string;
    /** 每次更新前求值：站点门 + 子开关（设置流热更）。 */
    isEnabled: () => boolean;
    library: ActorLibraryPort;
    subscriptions: ActorSubscriptionPort;
    notify?: (message: string, kind?: 'success' | 'error' | 'info') => void;
    logger?: (message: string, error?: unknown) => void;
}

export interface ActorPageActionsController {
    update(page: SitePage): void;
    dispose(): void;
}

const CONTAINER_CLASS = 'x-actor-page-actions';
const BTN_ATTR = 'data-x-apa-action';
const BTN_BASE_CLASS = 'x-apa-btn';

type ActionKind = 'favorite' | 'blacklist' | 'subscribe';

const LABELS: Record<ActionKind, { off: string; on: string }> = {
    favorite: { off: '收藏', on: '取消收藏' },
    blacklist: { off: '拉黑', on: '取消拉黑' },
    subscribe: { off: '订阅新作品', on: '取消订阅' },
};

export function actorPageActionsNamespacedId(siteId: string, externalId: string): string {
    return `${siteId}:${externalId}`;
}

export function createActorPageActions(deps: ActorPageActionsDeps): ActorPageActionsController {
    const notify = deps.notify ?? (() => undefined);
    const log = deps.logger ?? ((message, error) => console.debug(`[actorPageActions:${deps.siteId}] ${message}`, error ?? ''));
    let disposed = false;

    async function ensureRecord(page: SitePage, id: string, profileUrl: string): Promise<boolean> {
        const existing = await deps.library.getActorById(id);
        if (existing) return true;
        const name = page.bindings.actor?.name?.trim();
        if (!name) return false;
        const now = Date.now();
        await deps.library.saveActor({
            id,
            name,
            aliases: [],
            gender: 'female',
            category: 'unknown',
            profileUrl,
            createdAt: now,
            updatedAt: now,
        });
        return true;
    }

    function makeButton(kind: ActionKind): HTMLAnchorElement {
        const btn = document.createElement('a');
        btn.href = 'javascript:void(0)';
        btn.className = BTN_BASE_CLASS;
        btn.setAttribute(BTN_ATTR, kind);
        btn.style.display = 'inline-flex';
        btn.style.verticalAlign = 'middle';
        btn.style.marginRight = '6px';
        return btn;
    }

    async function renderStates(page: SitePage, id: string, btns: Record<ActionKind, HTMLAnchorElement>): Promise<void> {
        try {
            const record = await deps.library.getActorById(id);
            // 库口径：记录存在且 favorited !== false 才算已收藏；无记录=未收藏（与遗留判定一致）。
            btns.favorite.textContent = record && record.favorited !== false ? LABELS.favorite.on : LABELS.favorite.off;
            btns.blacklist.textContent = record?.blacklisted === true ? LABELS.blacklist.on : LABELS.blacklist.off;
            const subs = await deps.subscriptions.getSubscriptions();
            btns.subscribe.textContent = subs.some(s => s.actorId === id) ? LABELS.subscribe.on : LABELS.subscribe.off;
        } catch (error) {
            log('按钮状态读取失败', error);
        }
    }

    return {
        update(page: SitePage): void {
            if (disposed) return;
            if (!deps.isEnabled()) return;
            if (page.snapshot.kind !== 'actor') return;
            const subject = page.snapshot.subject;
            const host = page.bindings.actor?.host;
            if (!subject || subject.kind !== 'actor' || !host) return;
            if (host.querySelector(`.${CONTAINER_CLASS}`)) return; // 幂等：已注入

            const id = actorPageActionsNamespacedId(deps.siteId, subject.externalId);
            const profileUrl = page.snapshot.context.url; // 已在 kind=actor 守卫内收窄
            const container = document.createElement('span');
            container.className = CONTAINER_CLASS;
            container.style.display = 'inline-flex';
            container.style.gap = '4px';
            container.style.marginLeft = '8px';
            container.style.verticalAlign = 'middle';
            const btns = {
                favorite: makeButton('favorite'),
                blacklist: makeButton('blacklist'),
                subscribe: makeButton('subscribe'),
            } as Record<ActionKind, HTMLAnchorElement>;
            container.append(btns.favorite, btns.blacklist, btns.subscribe);
            host.appendChild(container);

            btns.favorite.addEventListener('click', () => {
                void (async () => {
                    try {
                        const current = btns.favorite.textContent === LABELS.favorite.on;
                        if (!current && !await ensureRecord(page, id, profileUrl)) {
                            notify('未能获取演员信息，操作失败', 'error');
                            return;
                        }
                        if (current) {
                            await deps.library.setFavorited(id, false);
                            notify('已取消收藏', 'success');
                        } else {
                            await deps.library.setFavorited(id, true);
                            notify('收藏成功', 'success');
                        }
                        await renderStates(page, id, btns);
                    } catch (error) {
                        log('切换收藏失败', error);
                        notify('操作失败', 'error');
                    }
                })();
            });

            btns.blacklist.addEventListener('click', () => {
                void (async () => {
                    try {
                        const current = btns.blacklist.textContent === LABELS.blacklist.on;
                        if (!await ensureRecord(page, id, profileUrl)) {
                            notify('未能获取演员信息，无法拉黑', 'error');
                            return;
                        }
                        await deps.library.setBlacklisted(id, !current);
                        notify(current ? '已取消拉黑' : '已拉黑该演员', 'success');
                        await renderStates(page, id, btns);
                    } catch (error) {
                        log('切换拉黑失败', error);
                        notify('操作失败', 'error');
                    }
                })();
            });

            btns.subscribe.addEventListener('click', () => {
                void (async () => {
                    try {
                        const current = btns.subscribe.textContent === LABELS.subscribe.on;
                        if (current) {
                            await deps.subscriptions.removeSubscription(id);
                            notify('已取消订阅', 'success');
                        } else {
                            if (!await ensureRecord(page, id, profileUrl)) {
                                notify('未能获取演员信息，无法订阅', 'error');
                                return;
                            }
                            try {
                                await deps.subscriptions.addSubscription(id);
                                notify('已订阅该演员的新作品', 'success');
                            } catch (error) {
                                // 竞态：库里已在订阅列表（与遗留管线同口径吞掉为 info）
                                if (error instanceof Error && /已经订阅/.test(error.message)) {
                                    notify('该演员已在订阅列表', 'info');
                                } else {
                                    throw error;
                                }
                            }
                        }
                        await renderStates(page, id, btns);
                    } catch (error) {
                        log('切换订阅失败', error);
                        notify('操作失败', 'error');
                    }
                })();
            });

            void renderStates(page, id, btns);
        },
        dispose(): void {
            disposed = true;
            for (const node of [...document.querySelectorAll(`.${CONTAINER_CLASS}`)]) node.remove();
        },
    };
}
