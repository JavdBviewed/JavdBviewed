/** @file sourceMetadata.ts @description 来源日期与明确分钟单位校验 @module shared/utils */
export function validCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}
export function parseDurationMinutes(value: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*(?:分鐘|分钟|分|minutes?|minute\(s\)|mins?)$/i.exec(value.trim());
  if (!match) return undefined;
  const minutes = Number(match[1]); return Number.isFinite(minutes) && minutes > 0 && minutes <= 10080 ? minutes : undefined;
}
