/**
 * @file mergeMessages.test.ts
 * @description 消息中心领域测试：双来源合并、去重、撤回三档、过期判定、响应解析
 * @module features/messageCenter
 */
import { describe, expect, it } from 'vitest';
import { buildMessageKey, mergeMessages } from './mergeMessages';
import { parseMessagesResponse } from './parseMessagesResponse';
import type { RemoteMessage } from './types';

const NOW = new Date('2026-12-15T12:00:00+08:00').getTime();

function message(overrides: Partial<RemoteMessage> = {}): RemoteMessage {
  return {
    id: 'm1',
    revision: 1,
    kind: 'announcement',
    severity: 'normal',
    title: '标题',
    body: '正文',
    publishedAt: NOW - 60_000,
    status: 'active',
    ...overrides,
  };
}

describe('mergeMessages', () => {
  it('合并两个来源并打上来源标签与本地键', () => {
    const result = mergeMessages({
      official: [message({ id: 'a1', title: '官方一' })],
      cloud: [message({ id: 'c1', title: '云一' })],
      now: NOW,
    });

    expect(result.messages).toHaveLength(2);
    const official = result.messages.find(item => item.id === 'a1');
    const cloud = result.messages.find(item => item.id === 'c1');
    expect(official?.source).toBe('official');
    expect(official?.key).toBe(buildMessageKey('official', 'a1'));
    expect(cloud?.source).toBe('cloud');
    expect(cloud?.key).toBe(buildMessageKey('cloud', 'c1'));
    expect(result.purgeReadKeys).toEqual([]);
  });

  it('两个来源的相同 id 不算重复（按 (source,id) 去重）', () => {
    const result = mergeMessages({
      official: [message({ id: 'dup' })],
      cloud: [message({ id: 'dup' })],
      now: NOW,
    });
    expect(result.messages).toHaveLength(2);
    expect(new Set(result.messages.map(item => item.key)).size).toBe(2);
  });

  it('同一来源内同 id 多条只保留 revision 较高的一条', () => {
    const result = mergeMessages({
      official: [
        message({ id: 'same', revision: 1, title: '旧标题' }),
        message({ id: 'same', revision: 3, title: '新标题' }),
        message({ id: 'same', revision: 2, title: '中间标题' }),
      ],
      now: NOW,
    });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.title).toBe('新标题');
    expect(result.messages[0]?.revision).toBe(3);
  });

  it('按发布时间倒序排列', () => {
    const result = mergeMessages({
      official: [
        message({ id: 'old', publishedAt: NOW - 90_000 }),
        message({ id: 'new', publishedAt: NOW - 1_000 }),
      ],
      cloud: [message({ id: 'mid', publishedAt: NOW - 30_000 })],
      now: NOW,
    });
    expect(result.messages.map(item => item.id)).toEqual(['new', 'mid', 'old']);
  });

  it('撤回 show：保留条目、recall=void、链接照样带出来（由展示层禁用）', () => {
    const result = mergeMessages({
      official: [message({
        id: 'recalled-show',
        status: 'recalled',
        recallPolicy: 'show',
        recallReason: '误发',
        links: [{ label: '查看详情', url: 'https://example.com/a' }],
      })],
      now: NOW,
    });

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.recall).toBe('void');
    expect(result.messages[0]?.recallReason).toBe('误发');
    expect(result.messages[0]?.links).toHaveLength(1);
    expect(result.purgeReadKeys).toEqual([]);
  });

  it('撤回 remove：从列表移除并交回待清键', () => {
    const result = mergeMessages({
      official: [message({ id: 'gone', status: 'recalled', recallPolicy: 'remove' })],
      now: NOW,
    });
    expect(result.messages).toHaveLength(0);
    expect(result.purgeReadKeys).toEqual([buildMessageKey('official', 'gone')]);
  });

  it('撤回 keep：保留原样，只标可能已过期', () => {
    const result = mergeMessages({
      official: [message({ id: 'keep', status: 'recalled', recallPolicy: 'keep' })],
      now: NOW,
    });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.recall).toBe('possibly-expired');
  });

  it('recalled 但客户端不认这一档：过滤不显示并清本地记录', () => {
    const result = mergeMessages({
      official: [message({ id: 'unknown', status: 'recalled' })],
      now: NOW,
    });
    expect(result.messages).toHaveLength(0);
    expect(result.purgeReadKeys).toEqual([buildMessageKey('official', 'unknown')]);
  });

  it('expiresAt 已过标为已过期，未过的不标', () => {
    const result = mergeMessages({
      official: [
        message({ id: 'expired', expiresAt: NOW - 1 }),
        message({ id: 'alive', expiresAt: NOW + 60_000 }),
        message({ id: 'no-expiry' }),
      ],
      now: NOW,
    });

    const byId = new Map(result.messages.map(item => [item.id, item]));
    expect(byId.get('expired')?.expired).toBe(true);
    expect(byId.get('alive')?.expired).toBe(false);
    expect(byId.get('no-expiry')?.expired).toBe(false);
  });

  it('撤回 show 且已过期时两条状态都带上（展示层以作废优先）', () => {
    const result = mergeMessages({
      official: [message({ id: 'both', status: 'recalled', recallPolicy: 'show', expiresAt: NOW - 1 })],
      now: NOW,
    });
    expect(result.messages[0]?.recall).toBe('void');
    expect(result.messages[0]?.expired).toBe(true);
  });

  it('notice 级别的消息原样带入合并结果', () => {
    const result = mergeMessages({
      official: [message({ id: 'n1', severity: 'notice' })],
      now: NOW,
    });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.severity).toBe('notice');
  });
});

describe('parseMessagesResponse', () => {
  it('收敛合法响应并带回 serverRevision', () => {
    const payload = parseMessagesResponse({
      serverRevision: 7,
      messages: [{
        id: 'ok',
        revision: 2,
        kind: 'system',
        severity: 'important',
        title: '标题',
        body: '正文',
        publishedAt: NOW,
        links: [{ label: '站点', url: 'https://example.com/x' }],
        status: 'recalled',
        recallPolicy: 'show',
      }],
    });

    expect(payload?.serverRevision).toBe(7);
    expect(payload?.messages).toHaveLength(1);
    expect(payload?.messages[0]?.severity).toBe('important');
    expect(payload?.messages[0]?.recallPolicy).toBe('show');
    expect(payload?.messages[0]?.links?.[0]?.url).toBe('https://example.com/x');
  });

  it('结构不合法返回 null', () => {
    expect(parseMessagesResponse(null)).toBeNull();
    expect(parseMessagesResponse({ messages: 'nope' })).toBeNull();
  });

  it('单条脏数据只跳过该条，不拖垮整个来源', () => {
    const payload = parseMessagesResponse({
      serverRevision: 1,
      messages: [
        { id: '', title: '没有 id' },
        { id: 'no-title' },
        { id: 'no-time', title: '缺发布时间' },
        { id: 'good', title: '正常', publishedAt: NOW },
      ],
    });
    expect(payload?.messages.map(item => item.id)).toEqual(['good']);
  });

  it('丢掉非 http(s) 链接', () => {
    const payload = parseMessagesResponse({
      messages: [{
        id: 'x',
        title: '标题',
        publishedAt: NOW,
        links: [
          { label: '坏', url: 'javascript:alert(1)' },
          { label: '好', url: 'https://example.com/ok' },
        ],
      }],
    });
    expect(payload?.messages[0]?.links?.map(link => link.url)).toEqual(['https://example.com/ok']);
  });

  it('未知 kind / severity / recallPolicy 回落到默认值', () => {
    const payload = parseMessagesResponse({
      messages: [{
        id: 'x',
        title: '标题',
        publishedAt: NOW,
        kind: 'weird',
        severity: 'loud',
        status: 'recalled',
        recallPolicy: 'nuke',
      }],
    });
    const parsed = payload?.messages[0];
    expect(parsed?.kind).toBe('announcement');
    expect(parsed?.severity).toBe('normal');
    expect(parsed?.recallPolicy).toBeUndefined();
  });

  it('接受 notice 严重度并保留原值', () => {
    const payload = parseMessagesResponse({
      messages: [{
        id: 'n1',
        title: '注意公告',
        publishedAt: NOW,
        severity: 'notice',
      }],
    });
    expect(payload?.messages).toHaveLength(1);
    expect(payload?.messages[0]?.severity).toBe('notice');
  });
});
