/**
 * @file index.ts
 * @description 消息中心统一导出
 * @module features/messageCenter
 */
export type {
  ClientMessage,
  ClientRecallEffect,
  MessageCenterSnapshot,
  MessageFilterChip,
  MessageKeyStampMap,
  MessageSource,
  MessageUnreadCounts,
  RecallPolicy,
  RemoteMessage,
  RemoteMessageKind,
  RemoteMessageLink,
  RemoteMessageSeverity,
  RemoteMessageStatus,
  SourceCacheRecord,
  SourceFetchOutcome,
  SourceFetchStatus,
  SourceMessagesPayload,
  SourceViewStatus,
} from './domain/types';
export { buildMessageKey, mergeMessages, type MergeMessagesInput, type MergeMessagesResult } from './domain/mergeMessages';
export { normalizeRemoteMessage, parseMessagesResponse } from './domain/parseMessagesResponse';
export {
  buildMessageSummary,
  countForChip,
  countUnread,
  filterMessages,
  formatBadgeText,
  formatMessageTime,
  formatPanelSubtitle,
  getSourceLabel,
  groupMessagesByDay,
  isMessageRead,
  isMessageUnread,
  isMessageVisible,
  resolveDayBucket,
  splitMessageBody,
} from './domain/messageQueries';
export {
  deleteMessageLocally,
  loadMessageCenterSnapshot,
  markAllMessagesRead,
  markMessageRead,
  markMessageUnread,
  refreshMessageCenter,
} from './application/messageCenterState';
export {
  buildCloudMessagesUrl,
  fetchAllMessageSources,
  fetchCloudMessages,
  fetchOfficialMessages,
} from './application/messageSources';
export {
  hasMessageCenterStorageChange,
  MESSAGE_CENTER_LOCAL_KEY,
  MESSAGE_CENTER_RELEVANT_KEYS,
  subscribeMessageCenterStorage,
} from './application/messageCenterStorage';
export {
  MAX_LOCAL_MESSAGES,
  publishLocalMessage,
  type LocalMessageInput,
} from './application/localMessages';
export {
  MESSAGE_CENTER_BELL_ID,
  mountMessageCenterBell,
  type MessageCenterBellHandle,
  type MessageCenterBellOptions,
} from './ui/messageCenterBell';
export {
  createMessageCenterAllView,
  type MessageCenterAllViewController,
  type MessageCenterAllViewOptions,
} from './ui/messageCenterAllView';
export {
  createMessageCenterPanel,
  type MessageCenterPanelController,
  type MessageCenterPanelDeps,
  type MessageCenterPanelOptions,
} from './ui/messageCenterPanel';
export {
  renderMessageDetail,
  renderMessageItem,
  renderMessageStateBlock,
  resolveItemStatusLabel,
  resolveSeverityKey,
  type MessageDetailRenderOptions,
  type MessageItemRenderContext,
  type MessageListState,
} from './ui/messageItemView';
export {
  MESSAGE_CENTER_STYLE_ID,
  MESSAGE_SEVERITY_META,
  ensureMessageCenterStyles,
  type MessageSeverityMeta,
} from './ui/messageCenterStyles';
