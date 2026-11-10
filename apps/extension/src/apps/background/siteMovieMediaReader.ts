/** 旧媒体判断的共享读取装配，详情和自动旧桥使用同一模型。 */
import { evidenceFromDeletionHistory, mergeWatchEvidenceStates } from '../../features/media/watchHistory';
import { createSiteMovieMediaReader } from '../../features/workMetadata/siteMovieMedia';
import { STORAGE_KEYS } from '../../utils/config';
import { getSettings } from '../../utils/storage';
export const readSiteMovieMedia = createSiteMovieMediaReader(async () => {
    const [stored, settings] = await Promise.all([
      chrome.storage.local.get([STORAGE_KEYS.EMBY_LIBRARY_STATE, STORAGE_KEYS.DRIVE115_LIBRARY_STATE, STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE, STORAGE_KEYS.MEDIA_WATCH_EVIDENCE, STORAGE_KEYS.MEDIA_DELETION_HISTORY]),
      getSettings(),
    ]);
    return { embyIndex: stored[STORAGE_KEYS.EMBY_LIBRARY_STATE], drive115State: stored[STORAGE_KEYS.DRIVE115_LIBRARY_STATE],
      localState: stored[STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE], servers: settings.emby?.mediaServers,
      watchEvidence: mergeWatchEvidenceStates(stored[STORAGE_KEYS.MEDIA_WATCH_EVIDENCE], evidenceFromDeletionHistory(stored[STORAGE_KEYS.MEDIA_DELETION_HISTORY])) };
  });
