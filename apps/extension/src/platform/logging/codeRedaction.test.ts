/**
 * @file codeRedaction.test.ts
 * @description 日志中心番号脱敏规则的单测（规则刻意保守，别把它改成宽松匹配）
 * @module platform/logging
 */
import { describe, expect, it } from 'vitest';
import { containsCodeToken, redactCodeTokens } from './codeRedaction';

describe('redactCodeTokens', () => {
  it('遮住字母+数字型番号（大小写都要）', () => {
    expect(redactCodeTokens('Found record for ALDN-628: status=viewed')).toBe('Found record for 番号: status=viewed');
    expect(redactCodeTokens('found record for aldn-628')).toBe('found record for 番号');
    expect(redactCodeTokens('封面 abcd1234 已缓存')).toBe('封面 番号 已缓存');
  });

  it('遮住数字加分段尾号的形态（无码 / FC2）', () => {
    expect(redactCodeTokens('写入站点记录 111426_001 完成')).toBe('写入站点记录 番号 完成');
    expect(redactCodeTokens('fc2-ppv-1234567')).toBe('fc2-番号');
  });

  it('指称词紧跟的裸数字也遮住（JavDB 数字型作品号）', () => {
    expect(redactCodeTokens('已复制番号: 774412')).toBe('已复制番号: 番号');
    expect(redactCodeTokens('videoId=774412')).toBe('videoId=番号');
  });

  it('不带指称词的裸数字放过：那些是耗时与计数，遮掉日志就没法看了', () => {
    expect(redactCodeTokens('request took 12345 ms')).toBe('request took 12345 ms');
    expect(redactCodeTokens('{"phase":"idle","delay":20000}')).toBe('{"phase":"idle","delay":20000}');
    expect(redactCodeTokens('batch 32 entries flushed')).toBe('batch 32 entries flushed');
  });

  it('幂等：脱敏过的文本再跑一遍不变', () => {
    const once = redactCodeTokens('Found record for ALDN-628: status=viewed');
    expect(redactCodeTokens(once)).toBe(once);
  });

  it('非字符串与空串直接返回，不抛异常', () => {
    expect(redactCodeTokens('')).toBe('');
    // @ts-expect-error 运行期防御：调用方可能传进 undefined
    expect(redactCodeTokens(undefined)).toBeUndefined();
  });

  it('containsCodeToken 与 redact 判定一致，且复用不踩 lastIndex', () => {
    const text = '无码 111426_001 已入库';
    expect(containsCodeToken(text)).toBe(true);
    expect(containsCodeToken(text)).toBe(true);
    expect(containsCodeToken('普通消息')).toBe(false);
  });

  it('记录一处已知误伤：字符集/标准名里的「字母-数字」会被当成番号', () => {
    // 这条不是 bug 复现，是把取舍写死：这类消息本来就极少出现在日志里。
    expect(redactCodeTokens('charset ISO-8601 解析失败')).toBe('charset 番号 解析失败');
  });
});
