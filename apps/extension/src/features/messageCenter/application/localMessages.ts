/**
 * @file localMessages.ts
 * @description 本机事件消息写入：扩展自身事件（线路更新 / 新作品 / 月报 / Cloud 登录状态）进消息中心，不再弹浏览器系统通知
 * @module features/messageCenter
 */
import type { RemoteMessage, RemoteMessageLink, RemoteMessageSeverity } from '../domain/types';
import { readMessageCenterStorage, saveLocalMessages } from './messageCenterStorage';

/** 本机消息最多保留条数（超出按发布时间淘汰最旧的） */
export const MAX_LOCAL_MESSAGES = 50;

export interface LocalMessageInput {
  /** 稳定 id：相同 id 再次写入会以新内容覆盖并递增 revision */
  id: string;
  title: string;
  body: string;
  severity?: RemoteMessageSeverity;
  links?: RemoteMessageLink[];
  publishedAt?: number;
}

/** 进程内串行化，避免两个事件同时读改写导致丢消息 */
let writeChain: Promise<void> = Promise.resolve();

/** 写入一条本机事件消息到消息中心本地列表（已读/未读沿用消息中心统一的 readKeys 机制） */
export function publishLocalMessage(input: LocalMessageInput): Promise<void> {
  const task = writeChain.then(async () => {
    const storage = await readMessageCenterStorage();
    const now = input.publishedAt ?? Date.now();
    const message: RemoteMessage = {
      id: input.id,
      revision: 1,
      kind: 'system',
      severity: input.severity ?? 'normal',
      title: input.title,
      body: input.body,
      publishedAt: now,
      status: 'active',
    };
    if (input.links && input.links.length) {
      message.links = input.links.map((link) => ({ ...link }));
    }

    const existingIndex = storage.localMessages.findIndex((item) => item.id === message.id);
    let next: RemoteMessage[];
    if (existingIndex >= 0) {
      const previous = storage.localMessages[existingIndex];
      message.revision = previous.revision + 1;
      message.publishedAt = input.publishedAt ?? previous.publishedAt ?? now;
      next = storage.localMessages.map((item, index) => (index === existingIndex ? message : item));
    } else {
      next = [...storage.localMessages, message];
    }
    next.sort((a, b) => b.publishedAt - a.publishedAt);
    next = next.slice(0, MAX_LOCAL_MESSAGES);
    await saveLocalMessages(next);
  });
  writeChain = task.catch(() => undefined);
  return task;
}
