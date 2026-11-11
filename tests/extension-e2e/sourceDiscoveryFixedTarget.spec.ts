/** 人工关联固定作品目标后的发现列表分组、整组已读/隐藏与围栏；站点数据全部合成。 */
import { test, expect, type Page } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl } from '../../scripts/extensionHarness';
import { options, dashboard, send, exported } from './helpers/sourceSubscriptionFixture';
import { changeSubscription, mergeDiscovery, changeDiscoveryState } from '../../apps/extension/src/features/sourceSubscriptions/state';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { siteMovieKey, sourceWriteExpectation, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { SourceLibraryBackup } from '../../apps/extension/src/shared/protocols/sourceLibraryBackup';
import type { SourceDiscoveryGroup } from '../../apps/extension/src/shared/protocols/sourceDiscoveryGroup';

const ref = (siteId: string, id: string): SiteMovieRef => ({ siteId, kind: 'movie', externalId: id });
const TARGET = ref('javbus', 'ABC-001');
const ATTACH_1 = ref('missav', 'XYZ-001');
const ATTACH_2 = ref('site-f', 'QRS-001');
const ATTACH_3 = ref('site-g', 'UVW-001');

function heads() {
  const input = { ref: TARGET, sourceUrl: 'https://www.javbus.com/abc-001', localeHint: 'und', fields: { code: { value: 'ABC-001', coverage: 'complete' as const }, title: { value: 'Synthetic ABC-001', coverage: 'complete' as const } }, identity: { scheme: 'av-catalog', code: 'ABC-001', facts: [{ name: 'javbus.uc', value: '0' }] } };
  const head = advanceSourceMovie(undefined, input, 1)!;
  return { head, observation: { key: [head.key, 1], headKey: head.key, revision: 1, observedAt: 1, input } as const };
}
function work(siteId: string, id: string) {
  const subscription = changeSubscription(undefined, { ref: { siteId, kind: 'actor', externalId: `${id}-actor` }, name: `${siteId} synthetic actor`, url: `https://source.example/star/${id}-actor`, enabled: true, removed: false, expectedRevision: 0 }, 1);
  return mergeDiscovery(undefined, subscription, { ref: ref(siteId, id), sourceUrl: `https://source.example/${id}`, localeHint: 'und', fields: { code: { value: id, coverage: 'complete' }, title: { value: `Synthetic ${id}`, coverage: 'complete' } } }, 2);
}
function fixture(extraAttachments: Array<SiteMovieRef> = []): SourceLibraryBackup {
  const h = heads();
  const sites = [TARGET, ATTACH_1, ATTACH_2, ...extraAttachments];
  return {
    format: 'javdb-source-library', version: 5, exportedAt: 1,
    movieStates: sites.map(r => r.siteId === TARGET.siteId && r.externalId === TARGET.externalId
      ? { key: siteMovieKey(r), schemaVersion: 1, ref: r, status: 'untracked', updatedAt: 0, bindingRevision: 0 }
      : { key: siteMovieKey(r), schemaVersion: 1, ref: r, status: 'untracked', updatedAt: 0, bindingRevision: 1, sourceTarget: TARGET }),
    sourceHeads: [h.head],
    sourceObservations: [h.observation],
    sourceSubscriptions: sites.map(site => changeSubscription(undefined, { ref: { siteId: site.siteId, kind: 'actor', externalId: `${site.externalId}-actor` }, name: `${site.siteId} synthetic actor`, url: `https://source.example/star/${site.externalId}-actor`, enabled: true, removed: false, expectedRevision: 0 }, 1)),
    sourceWorks: sites.map(site => work(site.siteId, site.externalId)),
  };
}
async function importRows(page: Page, data: SourceLibraryBackup) { const result = await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(data) }); expect(result.success, result.error).toBe(true); }
async function groups(page: Page, filter = 'all') { const result = await send(page, { type: 'SOURCE_SUBSCRIPTION:GROUPS', filter }); expect(result.success, result.error).toBe(true); return result.groups as SourceDiscoveryGroup[]; }
const action = (group: SourceDiscoveryGroup, field: 'isRead' | 'isHidden', value: boolean) => ({ type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key: group.key, field, value, expectedMembers: group.members, ...(group.token ? { expectedGroupToken: group.token } : {}) });
async function rowData(page: Page) { const data = await exported(page); delete data.exportedAt; return data; }

test('fixed target groups the attached discovery sources and marks the whole group read without touching movie states', async ({}, info) => {
  const profile = info.outputPath('profile');
  const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);
    const page = await dashboard(context, 'discoveries');
    await importRows(page, fixture());
    const list = await groups(page);
    expect(list).toHaveLength(1);
    const group = list[0];
    expect(group.basis).toBe('explicit-source');
    expect(group.works).toHaveLength(3);
    expect(group.members.map(m => m.key).sort()).toEqual([siteMovieKey(TARGET), siteMovieKey(ATTACH_1), siteMovieKey(ATTACH_2)].sort());
    expect(group.token).toBeTruthy();
    expect(group.isRead).toBe(false);
    await page.getByRole('button', { name: '刷新列表' }).click();
    await expect(page.locator('[data-source-discovery-group]').filter({ hasText: '3 个影片来源' })).toContainText('已关联到作品目标');
    const before = await rowData(page);
    expect((await send(page, action(group, 'isRead', true))).success).toBe(true);
    const after = await rowData(page);
    expect(after.sourceWorks.filter((w: { isRead: boolean }) => w.isRead)).toHaveLength(3);
    expect(after.movieStates).toEqual(before.movieStates);
    expect(after.sourceHeads).toEqual(before.sourceHeads);
    expect(await groups(page, 'unread')).toHaveLength(0);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ fixedTargetGroup: 3, basis: 'explicit-source', wholeGroupRead: 3, movieStatesUntouched: true }));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});

test('rejects stale member state and late attachments for the fixed target group without partial writes', async ({}, info) => {
  const profile = info.outputPath('profile');
  const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);
    const page = await dashboard(context, 'discoveries');
    await importRows(page, fixture());
    const stale = (await groups(page))[0];
    const a1 = ATTACH_1;
    expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:STATE', key: siteMovieKey(a1), field: 'isRead', value: true, expectedRevision: 0 })).success).toBe(true);
    const current = (await groups(page))[0];
    expect(current.isRead).toBe(true);
    expect((await send(page, action(stale, 'isRead', true))).success).toBe(false);
    expect((await send(page, action(current, 'isRead', true))).success).toBe(true);
    const late = fixture([ATTACH_3]);
    await importRows(page, { format: late.format, version: 5, exportedAt: 2, movieStates: late.movieStates.filter(r => r.key === siteMovieKey(ATTACH_3)), sourceHeads: [], sourceObservations: [], sourceSubscriptions: late.sourceSubscriptions.filter(s => s.ref.externalId === 'UVW-001-actor'), sourceWorks: late.sourceWorks.filter(w => w.key === siteMovieKey(ATTACH_3)) });
    const before = await rowData(page);
    expect((await send(page, action(current, 'isHidden', true))).success).toBe(false);
    expect(await rowData(page)).toEqual(before);
    const refreshed = (await groups(page))[0];
    expect(refreshed.works).toHaveLength(4);
    expect((await send(page, action(refreshed, 'isHidden', true))).success).toBe(true);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ staleStateRejected: true, lateAttachmentRejected: true, noPartialWrites: true, refreshedGroupAccepted: 4 }));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});

test('unbind returns the member to its own group and preserves every read choice', async ({}, info) => {
  const profile = info.outputPath('profile');
  const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);
    const page = await dashboard(context, 'discoveries');
    await importRows(page, fixture());
    expect((await send(page, action((await groups(page))[0], 'isRead', true))).success).toBe(true);
    const read = (await rowData(page)).sourceWorks.filter((w: { isRead: boolean }) => w.isRead).length;
    expect(read).toBe(3);
    const viewResult = await send(page, { type: 'SITE_MOVIE:GET', ref: ATTACH_1 });
    expect(viewResult.success, viewResult.error).toBe(true);
    expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref: ATTACH_1, expectedBindingRevision: 1, ...sourceWriteExpectation(viewResult.movie) })).success).toBe(true);
    const list = await groups(page);
    expect(list).toHaveLength(2);
    const shared = list.find(g => g.works.length === 2)!;
    expect(shared.basis).toBe('explicit-source');
    expect(shared.isRead).toBe(true);
    expect(shared.conflicts.isRead).toBe(false);
    const solo = list.find(g => g.works.length === 1)!;
    expect(solo.works[0].key).toBe(siteMovieKey(ATTACH_1));
    expect(solo.basis).toBe('same-source');
    expect(solo.isRead).toBe(true);
    const saved = await rowData(page);
    expect(saved.movieStates.find((r: any) => r.key === siteMovieKey(ATTACH_1))).toMatchObject({ bindingRevision: 2 });
    expect(saved.movieStates.find((r: any) => r.key === siteMovieKey(ATTACH_1)).sourceTarget).toBeUndefined();
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ unbindSplitsGroup: true, readChoicesPreserved: 3, targetCleared: true }));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
