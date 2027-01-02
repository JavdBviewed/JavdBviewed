/**
 * @file localMessages.test.ts
 * @description 本机事件消息（线路更新/新作品/月报/Cloud 登录状态）写入消息中心并计入未读
 * @module features/messageCenter
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMessageCenterSnapshot } from './messageCenterState';
import { MAX_LOCAL_MESSAGES, publishLocalMessage } from './localMessages';
import { MESSAGE_CENTER_LOCAL_KEY } from './messageCenterStorage';
import type { RemoteMessage } from '../domain/types';

let store: Record<string, unknown> = {};

beforeEach(() => {
  store = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        async get(keys: string[]) {
          const out: Record<string, unknown> = {};
          for (const key of keys) {
            if (Object.prototype.hasOwnProperty.call(store, key)) out[key] = store[key];
          }
          return out;
        },
        async set(payload: Record<string, unknown>) {
          Object.assign(store, payload);
        },
        async remove(keys: string[]) {
          for (const key of keys) delete store[key];
        },
      },
    },
  });
});

describe('本机事件消息 → 消息中心', () => {
  it('写入后出现在消息中心快照里：来源本机、带标题/正文/严重度、计入未读', async () => {
    await publishLocalMessage({
      id: 'route-updated-1',
      title: '线路已更新',
      body: '已为 14 个域名启用扩展功能，请刷新页面使用',
      severity: 'notice',
      publishedAt: 1000,
    });

    const local = store[MESSAGE_CENTER_LOCAL_KEY] as RemoteMessage[];
    expect(local).toHaveLength(1);
    expect(local[0]).toMatchObject({
      id: 'route-updated-1',
      kind: 'system',
      severity: 'notice',
      status: 'active',
      title: '线路已更新',
      publishedAt: 1000,
    });

    const snapshot = await loadMessageCenterSnapshot(2000);
    expect(snapshot.messages.map((m) => m.key)).toEqual(['local:route-updated-1']);
    expect(snapshot.messages[0].source).toBe('local');
    expect(snapshot.unread).toEqual({ total: 1, official: 0, cloud: 0, local: 1 });
    expect(snapshot.sourceStatus.local).toBe('ok');
    expect(snapshot.hasCache).toBe(true);
  });

  it('相同 id 再次写入覆盖内容并递增 revision，不产生重复条目', async () => {
    await publishLocalMessage({ id: 'monthly-2026-12', title: '月报已生成', body: '旧', publishedAt: 1000 });
    await publishLocalMessage({ id: 'monthly-2026-12', title: '月报已生成', body: '新', publishedAt: 2000 });

    const local = store[MESSAGE_CENTER_LOCAL_KEY] as RemoteMessage[];
    expect(local).toHaveLength(1);
    expect(local[0]).toMatchObject({ id: 'monthly-2026-12', body: '新', revision: 2, publishedAt: 2000 });
    const snapshot = await loadMessageCenterSnapshot(3000);
    expect(snapshot.unread.local).toBe(1);
  });

  it(`最多保留 ${MAX_LOCAL_MESSAGES} 条，超出按发布时间淘汰最旧的`, async () => {
    for (let i = 0; i < MAX_LOCAL_MESSAGES + 3; i += 1) {
      await publishLocalMessage({ id: `event-${i}`, title: `事件 ${i}`, body: '正文', publishedAt: 1000 + i });
    }
    const local = store[MESSAGE_CENTER_LOCAL_KEY] as RemoteMessage[];
    expect(local).toHaveLength(MAX_LOCAL_MESSAGES);
    expect(local[0].id).toBe(`event-${MAX_LOCAL_MESSAGES + 2}`);
    expect(local[local.length - 1].id).toBe('event-3');
  });
});
