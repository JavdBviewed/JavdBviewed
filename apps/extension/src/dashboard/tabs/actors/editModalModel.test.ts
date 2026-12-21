import { describe, expect, it } from 'vitest';
import type { ActorRecord } from '../../../types';
import {
  buildActorEditModalHtml,
  buildActorRecordFromEditFormValues,
  getActorEditFormValuesFromRecord,
  normalizeActorEditableFieldValue,
  parseActorAliases,
  shouldAutoLockActorField,
} from './editModalModel';

function actor(overrides: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'actor-1',
    name: 'Alice "Queen"',
    aliases: ['A-1', "Alice's Alt"],
    gender: 'female',
    category: 'censored',
    avatarUrl: 'https://example.com/avatar.jpg',
    profileUrl: 'https://javdb.com/actors/actor-1',
    createdAt: 1,
    updatedAt: 1,
    manuallyEditedFields: ['name'],
    wikiData: {
      age: 26,
      heightCm: 165,
      cup: 'D',
      retired: true,
      wikiUrl: 'https://example.com/wiki',
      ig: 'https://instagram.example/alice',
      tw: 'https://twitter.example/alice',
      source: 'wikipedia',
    },
    ...overrides,
  };
}

describe('actors edit modal model', () => {
  it('renders edit modal html with locked fields and wiki data', () => {
    const html = buildActorEditModalHtml(actor());

    expect(html).toContain('编辑演员: Alice &quot;Queen&quot;');
    expect(html).toContain('id="edit-actor-json"');
    expect(html).toContain('data-field-name="name"');
    expect(html).toContain('field-lock locked');
    expect(html).toContain('data-field-name="aliases"');
    expect(html).toContain('field-lock unlocked');
    expect(html).toContain('value="Alice &quot;Queen&quot;"');
    expect(html).toContain("Alice's Alt");
    expect(html).toContain('Wiki数据');
    expect(html).toContain('26岁');
    expect(html).toContain('Wikipedia');
    expect(html).toContain('Instagram');
  });

  it('builds actor record from form values and locked fields', () => {
    const record = buildActorRecordFromEditFormValues(
      actor({ updatedAt: 10 }),
      {
        id: ' actor-2 ',
        source: ' bongacams ',
        name: ' Alice New ',
        aliases: ' A, B ,, ',
        gender: 'female',
        category: 'uncensored',
        avatarUrl: '   ',
        blacklisted: true,
      },
      new Set(['aliases', 'avatarUrl']),
      12345,
    );

    expect(record).toMatchObject({
      id: 'bongacams:actor-2',
      source: 'bongacams',
      name: 'Alice New',
      aliases: ['A', 'B'],
      gender: 'female',
      category: 'uncensored',
      avatarUrl: undefined,
      blacklisted: true,
      manuallyEditedFields: ['aliases', 'avatarUrl'],
      updatedAt: 12345,
    });
    expect(record.createdAt).toBe(1);
    expect(record.profileUrl).toBe('https://javdb.com/actors/actor-1');
  });

  it('normalizes aliases and record values for json-to-form sync', () => {
    expect(parseActorAliases(' A, B ,, C ')).toEqual(['A', 'B', 'C']);
    expect(normalizeActorEditableFieldValue('aliases', ' A, B ,, C ')).toEqual(['A', 'B', 'C']);
    expect(normalizeActorEditableFieldValue('avatarUrl', '   ')).toBeUndefined();

    expect(getActorEditFormValuesFromRecord(actor({ aliases: ['A', 'B'], avatarUrl: undefined }))).toEqual({
      id: 'actor-1',
      source: 'javdb',
      name: 'Alice "Queen"',
      aliases: 'A, B',
      gender: 'female',
      category: 'censored',
      avatarUrl: '',
      blacklisted: false,
    });
  });

  it('decides when changed editable fields should be auto locked', () => {
    const source = actor({ aliases: ['A'], avatarUrl: undefined });

    expect(shouldAutoLockActorField(source, 'aliases', ['A'], new Set())).toBe(false);
    expect(shouldAutoLockActorField(source, 'aliases', ['A', 'B'], new Set())).toBe(true);
    expect(shouldAutoLockActorField(source, 'aliases', ['A', 'B'], new Set(['aliases']))).toBe(false);
    expect(shouldAutoLockActorField(source, 'avatarUrl', undefined, new Set())).toBe(false);
    expect(shouldAutoLockActorField(source, 'avatarUrl', 'https://example.com/new.jpg', new Set())).toBe(true);
  });

  it('站点演员的编辑框把站点前缀拆出去，只显示账号 ID，站点有独立输入框', () => {
    const imported = actor({
      id: 'bongacams:Lenamuti',
      name: 'Lenamuti',
      source: 'bongacams',
      identities: [{ siteId: 'bongacams', current: 'Lenamuti', former: [], currentUrl: 'https://bongacams.com/Lenamuti', confirmedAt: 1 }],
    });
    const html = buildActorEditModalHtml(imported);
    expect(html).toMatch(/id="edit-actor-id" value="Lenamuti"/);
    expect(html).toMatch(/id="edit-actor-source" value="bongacams"/);
    expect(html).not.toContain('id="edit-actor-id" value="bongacams:Lenamuti"');
    expect(getActorEditFormValuesFromRecord(imported)).toMatchObject({
      id: 'Lenamuti',
      source: 'bongacams',
    });
  });

  it('不改站点和账号时保留导入记录原来的库内主键', () => {
    const imported = actor({
      id: 'bongacams:Lenamuti',
      name: 'Lenamuti',
      source: 'bongacams',
      identities: [{ siteId: 'bongacams', current: 'Lenamuti', former: [], currentUrl: 'https://bongacams.com/Lenamuti', confirmedAt: 1 }],
    });
    const record = buildActorRecordFromEditFormValues(imported, getActorEditFormValuesFromRecord(imported), new Set(), 123);
    expect(record.id).toBe('bongacams:Lenamuti');
    expect(record.source).toBe('bongacams');
    expect(record.identities?.[0]?.siteId).toBe('bongacams');
  });

  it('单独修改站点时同步更新库内主键与身份所属站点', () => {
    const imported = actor({
      id: 'bongacams:Lenamuti',
      name: 'Lenamuti',
      source: 'bongacams',
      identities: [{ siteId: 'bongacams', current: 'Lenamuti', former: [], currentUrl: 'https://bongacams.com/Lenamuti', confirmedAt: 1 }],
    });
    const record = buildActorRecordFromEditFormValues(imported, {
      ...getActorEditFormValuesFromRecord(imported),
      source: 'stripchat',
    }, new Set(), 123);
    expect(record.id).toBe('stripchat:Lenamuti');
    expect(record.source).toBe('stripchat');
    expect(record.identities?.[0]?.siteId).toBe('stripchat');
  });
});
