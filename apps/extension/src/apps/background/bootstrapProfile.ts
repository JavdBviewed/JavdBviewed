export const BACKGROUND_BOOTSTRAP_STEPS = [
  'release-announcement',
  'drive115-proxy',
  'openlist-proxy',
  'migrations',
  'telemetry',
  'task-center-restore',
  'dynamic-content-scripts',
  'scout-domains',
  'emby-content-scripts',
  'route-auto-update',
  'webdav-router',
  'db-router',
  'site-data-router',
  'site-data-sync',
  'misc-router',
  'net-proxy-router',
  'covers-referer-dnr',
  'jd-api-origin-dnr',
  'ad-domain-dnr',
  'drive115-alarm',
  'alarm-wiring',
  'error-handlers',
  // 开发期远程重载通道（仅 VITE_JAVDB_DEV_RELOAD=1 的构建里真正注册）
  'dev-reload',
] as const;

export type BackgroundBootstrapStep = typeof BACKGROUND_BOOTSTRAP_STEPS[number];

export function parseBackgroundBootstrapSkipProfile(
  value: string | undefined,
): BackgroundBootstrapStep[] {
  const known = new Set<BackgroundBootstrapStep>(BACKGROUND_BOOTSTRAP_STEPS);
  const selected = new Set<BackgroundBootstrapStep>();
  for (const part of (value ?? '').split(',')) {
    const step = part.trim() as BackgroundBootstrapStep;
    if (known.has(step)) selected.add(step);
  }
  return BACKGROUND_BOOTSTRAP_STEPS.filter((step) => selected.has(step));
}

export function shouldRunBackgroundBootstrapStep(
  skippedSteps: readonly BackgroundBootstrapStep[],
  step: BackgroundBootstrapStep,
): boolean {
  return !skippedSteps.includes(step);
}
