/**
 * @file messageQueries.test.ts
 * @description 消息列表查询测试：未读计数、chip 计数、搜索、今天/昨天/更早分组、时间与角标文案
 * @module features/messageCenter
 */
import { describe, expect, it } from 'vitest';
import type { ClientMessage } from './types';
import {
  buildMessageSummary,
  countForChip,
  countUnread,
  filterMessages,
  formatBadgeText,
  formatMessageTime,
  formatPanelSubtitle,
  getSourceLabel,
  groupMessagesByDay,
  isMessageUnread,
  resolveDayBucket,
  splitMessageBody,
} from './messageQueries';

const NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();

function client(overrides: Partial<ClientMessage> = {}): ClientMessage {
  const id = overrides.id ?? 'm1';
  const source = overrides.source ?? 'official';
  return {
    source,
    id,
    key: `${source}:${id}`,
    revision: 1,
    kind: 'announcement',
    severity: 'normal',
    title: '标题',
    body: '正文',
    links: [],
    publishedAt: NOW - 3_600_000,
    expired: false,
    recall: 'none',
    ...overrides,
  };
}

describe('countUnread', () => {
  it('按来源分别计、角标取和', () => {
    const messages = [
      client({ id: 'a', source: 'official' }),
      client({ id: 'b', source: 'official' }),
      client({ id: 'c', source: 'cloud' }),
    ];
    expect(countUnread(messages, { readKeys: {}, hiddenKeys: {} })).toEqual({
      total: 3,
      official: 2,
      cloud: 1,
      local: 0,
    });
  });

  it('已读的不计', () => {
    const messages = [client({ id: 'a' }), client({ id: 'b' })];
    const context = { readKeys: { 'official:a': NOW }, hiddenKeys: {} };
    expect(countUnread(messages, context)).toEqual({ total: 1, official: 1, cloud: 0, local: 0 });
  });

  it('作废与已过期都不计未读', () => {
    const messages = [
      client({ id: 'void', recall: 'void' }),
      client({ id: 'expired', expired: true }),
      client({ id: 'keep', recall: 'possibly-expired' }),
    ];
    expect(countUnread(messages, { readKeys: {}, hiddenKeys: {} }).total).toBe(1);
    expect(isMessageUnread(messages[2] as ClientMessage, { readKeys: {}, hiddenKeys: {} })).toBe(true);
  });

  it('本地删除的不计', () => {
    const messages = [client({ id: 'a' })];
    expect(countUnread(messages, { readKeys: {}, hiddenKeys: { 'official:a': NOW } }).total).toBe(0);
  });
});

describe('countForChip / filterMessages', () => {
  const messages = [
    client({ id: 'a', source: 'official', title: '版本更新' }),
    client({ id: 'b', source: 'cloud', title: '同步失败', body: '云同步任务出错' }),
    client({ id: 'c', source: 'official', recall: 'void' }),
  ];
  const base = { readKeys: {}, hiddenKeys: {} };

  it('chip 数字：全部 / 未读 / 官方 / 我的云', () => {
    expect(countForChip(messages, 'all', base)).toBe(3);
    expect(countForChip(messages, 'unread', base)).toBe(2);
    expect(countForChip(messages, 'official', base)).toBe(2);
    expect(countForChip(messages, 'cloud', base)).toBe(1);
  });

  it('未读 chip 只留未读且不包含作废', () => {
    expect(filterMessages(messages, { ...base, chip: 'unread' }).map(item => item.id)).toEqual(['a', 'b']);
  });

  it('来源 chip 按来源筛', () => {
    expect(filterMessages(messages, { ...base, chip: 'cloud' }).map(item => item.id)).toEqual(['b']);
  });

  it('搜索命中标题与正文，忽略大小写与空白', () => {
    expect(filterMessages(messages, { ...base, chip: 'all', query: '  版本 ' }).map(item => item.id)).toEqual(['a']);
    expect(filterMessages(messages, { ...base, chip: 'all', query: '云同步' }).map(item => item.id)).toEqual(['b']);
  });
});

describe('groupMessagesByDay', () => {
  const today = new Date(2026, 11, 15, 9, 12).getTime();
  const yesterday = new Date(2026, 11, 14, 21, 4).getTime();
  const earlier = new Date(2026, 11, 7, 20, 40).getTime();

  it('按本地日历日分成今天/昨天/更早，空组不返回', () => {
    const groups = groupMessagesByDay([
      client({ id: 'a', publishedAt: today }),
      client({ id: 'b', publishedAt: yesterday }),
      client({ id: 'c', publishedAt: earlier }),
    ], NOW);

    expect(groups.map(group => group.label)).toEqual(['今天', '昨天', '更早']);
    expect(groups[0]?.messages.map(item => item.id)).toEqual(['a']);
    expect(groups[2]?.messages.map(item => item.id)).toEqual(['c']);
  });

  it('只有更早时不返回今天/昨天', () => {
    const groups = groupMessagesByDay([client({ id: 'c', publishedAt: earlier })], NOW);
    expect(groups.map(group => group.label)).toEqual(['更早']);
  });

  it('日历日判定', () => {
    expect(resolveDayBucket(today, NOW)).toBe('today');
    expect(resolveDayBucket(yesterday, NOW)).toBe('yesterday');
    expect(resolveDayBucket(earlier, NOW)).toBe('earlier');
  });
});

describe('文案', () => {
  it('时间：今天/昨天显示 HH:mm，更早显示 MM-DD HH:mm', () => {
    expect(formatMessageTime(new Date(2026, 11, 15, 9, 5).getTime(), NOW)).toBe('09:05');
    expect(formatMessageTime(new Date(2026, 11, 14, 21, 4).getTime(), NOW)).toBe('21:04');
    expect(formatMessageTime(new Date(2026, 11, 7, 20, 40).getTime(), NOW)).toBe('12-07 20:40');
  });

  it('角标：0 不显示、超过 99 显示 99+', () => {
    expect(formatBadgeText(0)).toBe('');
    expect(formatBadgeText(3)).toBe('3');
    expect(formatBadgeText(99)).toBe('99');
    expect(formatBadgeText(100)).toBe('99+');
  });

  it('副标题与来源标签', () => {
    expect(formatPanelSubtitle(4, 3)).toBe('4 条 · 3 条未读');
    expect(getSourceLabel('official')).toBe('官方');
    expect(getSourceLabel('cloud')).toBe('我的云');
  });

  it('摘要压成一行并截断', () => {
    expect(buildMessageSummary('  第一行\n第二行  ')).toBe('第一行 第二行');
    expect(buildMessageSummary('字'.repeat(20), 5)).toBe('字字字字字…');
  });

  it('正文按空行切段', () => {
    expect(splitMessageBody('第一段\n\n第二段\n\n\n第三段')).toEqual(['第一段', '第二段', '第三段']);
    expect(splitMessageBody('只有一段')).toEqual(['只有一段']);
    expect(splitMessageBody('   ')).toEqual([]);
  });
});
