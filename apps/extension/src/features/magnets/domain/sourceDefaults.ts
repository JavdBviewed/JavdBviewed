/**
 * @file sourceDefaults.ts
 * @description 磁力来源默认开关与缺失键合并（旧配置兼容）
 * @module features/magnets
 */
import type { MagnetSourceSettings } from './types';

/**
 * 来源默认值：
 * - sukebei/btdig/btsow 维持历史默认开启
 * - u9a9/sokitty 实测可用，默认开启
 * - torrentz2/javbus 维持默认关闭
 * - btsearch 当前域名不可用（DNS 异常/502），默认关闭，待域名恢复后由用户手动开启
 */
export const DEFAULT_MAGNET_SOURCES: MagnetSourceSettings = {
  sukebei: true,
  btdig: true,
  btsow: true,
  torrentz2: false,
  javbus: false,
  u9a9: true,
  sokitty: true,
  btsearch: false,
  custom: [],
};

/** 合并来源配置：缺失键回退默认值，custom 数组复制避免共享引用 */
export function mergeMagnetSourceSettings(
  ...parts: Array<Partial<MagnetSourceSettings> | undefined>
): MagnetSourceSettings {
  const merged: MagnetSourceSettings = {
    ...DEFAULT_MAGNET_SOURCES,
    custom: [...DEFAULT_MAGNET_SOURCES.custom],
  };

  parts.forEach((part) => {
    if (!part) return;
    (Object.keys(part) as Array<keyof MagnetSourceSettings>).forEach((key) => {
      const value = part[key];
      if (value === undefined) return;
      if (key === 'custom' && Array.isArray(value)) {
        merged.custom = [...value];
        return;
      }
      (merged as unknown as Record<string, unknown>)[key] = value;
    });
  });

  return merged;
}
