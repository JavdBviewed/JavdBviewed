/**
 * @file siteSessionContract.test.ts
 * @description 站点会话凭据契约：kind 与盐由站点名派生，JavDB 走出来的值与改前逐字相同
 * @module shared/protocols
 */
import { describe, expect, it } from 'vitest';
import {
  isSiteSessionKind,
  isUsableSessionSiteId,
  siteIdFromSessionKind,
  siteSessionItemId,
  siteSessionKind,
  siteSessionSalt,
} from './siteSessionContract';
import {
  isSessionIrrelevantCookieName,
  isSiteSessionCookieName,
  isSiteSessionPolicyUsable,
  listedSessionCookieSites,
  siteSessionCookiePolicy,
} from './siteSessionCookies';
import {
  JAVDB_SESSION_SALT,
  JAVDB_SESSION_VAULT_ITEM_ID,
  JAVDB_SESSION_VAULT_KIND,
} from '../../features/cloudSync/javdbSessionVault';

describe('契约派生', () => {
  it('kind 与盐就是站点名加固定后缀', () => {
    expect(siteSessionKind('javdb')).toBe('javdb-session');
    expect(siteSessionSalt('javdb')).toBe('javdb-session-v1');
    expect(siteSessionItemId('javdb')).toBe('javdb-session');
    expect(siteSessionKind('stripchat')).toBe('stripchat-session');
    expect(siteSessionSalt('stripchat')).toBe('stripchat-session-v1');
    expect(siteSessionKind('bongacams')).toBe('bongacams-session');
  });

  it('不合法的站点名派生不出东西，调用方据此跳过', () => {
    for (const bad of ['', '  ', 'JavDB', 'jav db', 'jav_db', undefined, null, 7]) {
      expect(siteSessionKind(bad)).toBe('');
      expect(siteSessionSalt(bad)).toBe('');
    }
    // 站点名本身允许连字符：类别名反推只剥掉最后一段后缀，不会把名字吃掉
    expect(isUsableSessionSiteId('javdb-session')).toBe(true);
    expect(siteIdFromSessionKind('javdb-session-session')).toBe('javdb-session');
  });

  it('类别名可以反推站点名，别的类别不当成会话项', () => {
    expect(isSiteSessionKind('stripchat-session')).toBe(true);
    expect(siteIdFromSessionKind('stripchat-session')).toBe('stripchat');
    expect(isSiteSessionKind('javdb-vault-key')).toBe(false);
    expect(isSiteSessionKind('session')).toBe(false);
    expect(siteIdFromSessionKind('random')).toBe('');
  });

  // 这条是回归钉子：派生改动一旦让 JavDB 的取值偏移，这里立刻红
  it('JavDB 派生出来的三个值与改前写字面量时逐字相同', () => {
    expect(JAVDB_SESSION_VAULT_KIND).toBe(siteSessionKind('javdb'));
    expect(JAVDB_SESSION_VAULT_ITEM_ID).toBe(siteSessionItemId('javdb'));
    expect(JAVDB_SESSION_SALT).toBe(siteSessionSalt('javdb'));
    expect(JAVDB_SESSION_VAULT_KIND).toBe('javdb-session');
    expect(JAVDB_SESSION_VAULT_ITEM_ID).toBe('javdb-session');
    expect(JAVDB_SESSION_SALT).toBe('javdb-session-v1');
    expect(JAVDB_SESSION_SALT).toHaveLength(16);
  });
});

describe('会话cookie取用清单', () => {
  it('JavDB 清单是既有三项，名字一个不改', () => {
    const policy = siteSessionCookiePolicy('javdb');
    expect(policy?.sessionCookieNames).toEqual(['_jdb_session', 'over18', 'cf_clearance']);
    expect(policy?.storeOnlyNames).toEqual(['cf_clearance']);
    expect(policy?.pendingRecon).toBe(false);
    expect(isSiteSessionPolicyUsable(policy)).toBe(true);
  });

  it('JavDB 清单里的名字照样命中，分析类不命中', () => {
    const policy = siteSessionCookiePolicy('javdb');
    for (const name of ['_jdb_session', 'over18', 'cf_clearance']) {
      expect(isSiteSessionCookieName(name, policy)).toBe(true);
    }
    for (const junk of ['_ga', 'ABTest_variant', 'AMP_client', 'baseAmplSdk', 'fbp', 'locale']) {
      expect(isSiteSessionCookieName(junk, policy)).toBe(false);
    }
  });

  it('清单写错也不会漏出分析类：挡在前面的那道按名字表生效', () => {
    const sloppy = {
      siteId: 'whoops',
      sessionCookieNames: ['_ga', 'ABTest_x', 'sess'],
      sessionCookieSuffixes: [],
      storeOnlyNames: [],
      builtinHosts: [],
      pendingRecon: false,
      reconQuestions: [],
    } as const;
    expect(isSiteSessionCookieName('_ga', sloppy)).toBe(false);
    expect(isSiteSessionCookieName('ABTest_x', sloppy)).toBe(false);
    expect(isSiteSessionCookieName('sess', sloppy)).toBe(true);
  });

  it('前缀表挡住的与用户点名的三类一致', () => {
    for (const name of ['ABTest_anything', 'AMP_something', 'baseAmplId']) {
      expect(isSessionIrrelevantCookieName(name)).toBe(true);
    }
    expect(isSessionIrrelevantCookieName('_jdb_session')).toBe(false);
    expect(isSessionIrrelevantCookieName('sess')).toBe(false);
  });

  it('StripChat 按 12-01 实勘的名字登记，与其它站点一样可采可用', () => {
    const policy = siteSessionCookiePolicy('stripchat');
    expect(policy?.pendingRecon).toBe(false);
    expect(policy?.sessionCookieNames).toEqual([
      'stripchat_com_sessionId',
      'stripchat_com_sessionRemember',
      '__Secure-csrf_token',
      'isVisitorsAgreementAccepted',
    ]);
    expect(isSiteSessionPolicyUsable(policy)).toBe(true);
    expect(isSiteSessionCookieName('stripchat_com_sessionId', policy)).toBe(true);
    expect(isSiteSessionCookieName('_ga', policy)).toBe(false);
    expect(listedSessionCookieSites()).toContain('stripchat');
  });

  it('每一条登记都只回答"取哪几个名字"，没有"要不要上传"这种开关', () => {
    // 12-03 用户定口径：云端是枢纽，传上去不影响它；不给任何一站单开上传开关，
    // 也就不会有多出来的一层状态与故障面。
    for (const siteId of listedSessionCookieSites()) {
      const policy = siteSessionCookiePolicy(siteId);
      expect(Object.keys(policy ?? {})).not.toContain('uploadNeeded');
    }
  });

  it('没登记的站点没有清单，一切按不采处理', () => {
    expect(siteSessionCookiePolicy('never-registered')).toBeUndefined();
    expect(isSiteSessionPolicyUsable(undefined)).toBe(false);
    expect(isSiteSessionCookieName('PHPSESSID', undefined)).toBe(false);
  });
});
