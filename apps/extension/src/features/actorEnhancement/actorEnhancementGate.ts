/**
 * 演员页增强功能的统一启用判断（单一事实来源）。
 *
 * 背景：设置里同一开关存在双写字段——
 * - `userExperience.enableActorEnhancement`（新设置表单的 userExperience 节，
 *   见 enhancementSettingsModel.ts 的 buildSettingsFromForm 写入）
 * - `actorEnhancement.enabled`（旧内容脚本直接读取的 actorEnhancement 节，
 *   同一表单保存时也会双写）
 *
 * 历史问题：bootstrap 的两处门控各读一个字段（preregister 读
 * `ux.enableActorEnhancement !== false`、add 读 `ae.enabled !== false`），
 * 老 profile 中 ux 字段显式为 false 而 ae.enabled 缺失时，UI 显示"关"
 * 但内容脚本实际仍"开"，两者分叉。
 *
 * 统一优先级与设置表单的读取映射保持一致
 * （enhancementSettingsModel.ts 中 form.enableActorEnhancement 的推导）：
 * `ux.enableActorEnhancement` 显式存在时以其为准，否则回退
 * `actorEnhancement.enabled !== false`（默认开）。
 */
export interface ActorEnhancementGateSettings {
    userExperience?: { enableActorEnhancement?: boolean } | null;
    actorEnhancement?: {
        enabled?: boolean;
        /**
         * WP-C2 新增：站点位（'javbus'/'missav' …）。缺省=关（不写 DEFAULT，存量零变化）；
         * JavDB 不读该位——遗留 `enabled` 语义逐字不变，避免存量用户因站点化掉增强。
         */
        sites?: Partial<Record<string, boolean>>;
    } | null;
}

/** 判断演员页增强是否启用（与设置表单显示的开关状态一致）。 */
export function isActorEnhancementEnabled(settings: ActorEnhancementGateSettings): boolean {
    const ux = settings.userExperience?.enableActorEnhancement;
    if (ux !== undefined) {
        return ux === true;
    }
    return settings.actorEnhancement?.enabled !== false;
}

/**
 * 站点化判定（WP-C2 #25 前置）：
 * - 'javdb'：直接走遗留 `isActorEnhancementEnabled`，行为逐字不变。
 * - 其它站点（javbus/missav）：全局门（同遗留优先级）开 **且** `actorEnhancement.sites[siteId]`
 *   显式 true 才放行；站点位缺省=关，存量设置无需迁移。
 */
export function isActorEnhancementEnabledForSite(
    settings: ActorEnhancementGateSettings,
    siteId: string,
): boolean {
    if (siteId === 'javdb') return isActorEnhancementEnabled(settings);
    return isActorEnhancementEnabled(settings) && settings.actorEnhancement?.sites?.[siteId] === true;
}
