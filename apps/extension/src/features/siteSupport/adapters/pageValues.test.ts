import { describe, expect, it } from 'vitest';
import { explicitCode } from './pageValues';

describe('explicitCode 显式番号校验', () => {
  it('接受连字符尾缀的页面显式番号', () => {
    expect(explicitCode('START-637-V')).toEqual({ raw: 'START-637-V', normalized: 'START-637-V' });
  });

  it('紧贴尾缀的既有写法保持原样', () => {
    expect(explicitCode('SSIS-123C')).toEqual({ raw: 'SSIS-123C', normalized: 'SSIS-123C' });
  });

  it('整段文本与候选不一致时不当番号', () => {
    expect(explicitCode('START-637 样本')).toBeUndefined();
    expect(explicitCode('')).toBeUndefined();
  });
});
