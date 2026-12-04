import { createRoot, type Root } from 'react-dom/client';
import { MediaMetadataBatches } from './MediaMetadataBatches';

/**
 * 数据同步页上资料确认批次那一块的节点标识。
 * 唯一出处是 apps/extension/src/dashboard/partials/tabs/sync.html，改名要两处一起改；
 * 这条对应关系由 tests/regression/mediaMetadataBatchesSyncMount.test.ts 钉住，
 * 12-01 那次改版删掉节点、这里只按标识找节点，面板整块消失且一声不吭。
 */
export const MEDIA_METADATA_SYNC_MOUNT_ID = 'media-metadata-sync-tasks';

let root: Root | undefined;

/** 进同步页时挂上资料确认批次；节点不在就在控制台留一行可定位的说明，界面上不向用户报错。 */
export function mountMediaMetadataBatches(): void {
  const container: HTMLElement | null = document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID);
  if (!container) {
    console.warn(`[dataSync] 数据同步页没有 id 为 "${MEDIA_METADATA_SYNC_MOUNT_ID}" 的节点，媒体影片资料同步不会出现；请检查 apps/extension/src/dashboard/partials/tabs/sync.html`);
    return;
  }
  if (root) return;
  root = createRoot(container);
  root.render(<MediaMetadataBatches />);
}

/** 页面释放时拆掉，和原来一样。 */
export function unmountMediaMetadataBatches(): void { root?.unmount(); root = undefined; }
