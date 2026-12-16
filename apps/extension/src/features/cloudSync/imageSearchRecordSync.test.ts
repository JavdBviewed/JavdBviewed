import { describe, expect, it } from 'vitest';
import { imageSearchRecordToSyncEntity } from './toSyncEntity';

const rec = {
  id: 'r1',
  at: 1700000000000,
  source: 'lens',
  status: 'started',
  imageName: 'abc.jpg',
  thumb: 'data:image/png;base64,AAAA',
  matches: [{ code: 'SSIS-001' }],
  note: '已在 Google Lens 打开识图',
};

describe('image_search_record 实体映射', () => {
  it('一条记录映射成一个实体，id 与 updatedAt 取自记录', () => {
    const entity = imageSearchRecordToSyncEntity(rec);
    expect(entity?.type).toBe('image_search_record');
    expect(entity?.id).toBe('r1');
    expect(entity?.updatedAt).toBe(rec.at);
    expect(entity?.payload).toMatchObject(rec as any);
  });

  it('缺 id 时不产出实体', () => {
    expect(imageSearchRecordToSyncEntity({ ...rec, id: '' })).toBeNull();
  });
});
