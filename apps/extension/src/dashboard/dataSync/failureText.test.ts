/**
 * @file failureText.test.ts
 * @description 失败说明只加一层名头
 * @module dashboard/dataSync
 */
import { describe, expect, it } from 'vitest';
import { syncFailureReason, syncFailureText } from './failureText';

describe('syncFailureText', () => {
  it('裸原因加上环节名头', () => {
    expect(syncFailureText('已观看', new Error('取不到 JavDB 账号信息：未登录 JavDB')))
      .toBe('已观看失败：取不到 JavDB 账号信息：未登录 JavDB');
  });

  it('已经带过名头的原样返回，不叠第二层', () => {
    const once = '已观看失败：取不到账号信息';
    expect(syncFailureText('已观看', once)).toBe(once);
    // 全角冒号也算带过名头
    expect(syncFailureText('全部同步', '已观看同步失败：取不到账号信息')).toBe('已观看同步失败：取不到账号信息');
  });

  it('三层各调一遍，结果仍是一层（12-03 界面上那句话套了三遍的根因）', () => {
    const reason = '取不到 JavDB 账号信息：未登录 JavDB';
    const layer1 = syncFailureText('已观看', reason);       // 取数层
    const layer2 = syncFailureText('已观看', layer1);       // 单站同步
    const layer3 = syncFailureText('全部同步', layer2);     // 全部同步
    expect(layer3).toBe('已观看失败：取不到 JavDB 账号信息：未登录 JavDB');
    expect(layer3.match(/失败/g)).toHaveLength(1);
  });

  it('label 自带"失败"两字时不重复加', () => {
    expect(syncFailureText('全部同步失败', new Error('取不到账号信息'))).toBe('全部同步失败：取不到账号信息');
  });

  it('原因取不到时也给一句能读的话', () => {
    expect(syncFailureReason(undefined)).toBe('原因未知');
    expect(syncFailureReason('   ')).toBe('原因未知');
    expect(syncFailureText('已观看', null)).toBe('已观看失败：原因未知');
  });
});
