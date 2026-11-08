/**
 * @file siteSupportLegacy.test.ts
 * @description 抽取前 JavDB 页面与旧记录键行为锁
 * @module tests/dom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { collectCurrentListVideoIds } from '../../apps/extension/src/features/contentState/recordCache';
import { classifyJavdbRoute } from '../../apps/extension/src/features/siteSupport';
import { getPageContext, getPageMainId, getPageTypeFromUrl } from '../../apps/extension/src/platform/browser/pageContext';

// 合成参考结构，不归档账号页面或真实收藏。
const cards = `<div class="movie-list">
  <div class="item"><a href="/v/OpaqueA"><div class="video-title"><strong>ABC-001</strong> Example</div></a></div>
  <div class="item"><a href="/v/OpaqueB"><div class="video-title"><strong>Studio.26.01.02</strong></div></a></div>
  <div class="item"><a href="/v/MixedCaseId?from=list"><div class="video-title"></div></a></div>
  <div class="item"><a href="/v/duplicate"><div class="video-title"><strong>ABC-001</strong></div></a></div>
  <div class="item"><div class="video-title"></div></div>
</div>`;

describe('JavDB reference behavior before adapter extraction', () => {
  beforeEach(() => { document.body.innerHTML = cards; });

  it('keeps exact legacy record keys, opaque fallback and duplicate card order', () => {
    expect(collectCurrentListVideoIds()).toEqual(['ABC-001', 'Studio.26.01.02', 'MixedCaseId', 'ABC-001']);
  });

  it.each([
    ['/v/AbCd?x=1#y', 'video', 'AbCd'],
    ['/v/AbCd/extra', 'video', 'AbCd'],
    ['/v/', 'video', ''],
    ['/actors/', 'actor', ''],
    ['/actors/ActorId?page=2', 'actor', 'ActorId'],
    ['/search?q=ABC-001&f=all', 'search', 'ABC-001'],
    ['/search?f=all', 'search', 'all'],
    ['/search', 'search', '/search'],
    ['/makers/MakerId', 'generic', '/makers/MakerId'],
    ['/', 'generic', '/'],
  ])('retains the public pageContext contract for %s', (path, type, id) => {
    const url = `https://javdb.com${path}`;
    expect(getPageTypeFromUrl(url)).toBe(type);
    expect(getPageMainId(url)).toBe(id);
    const route = classifyJavdbRoute(new URL(url));
    expect(route?.kind === 'detail').toBe(type === 'video');
    expect(route?.kind === 'actor').toBe(type === 'actor');
  });

  it('keeps page instance identity across consumers and handles invalid URLs', () => {
    expect(getPageContext('https://javdb.com/v/a').pageInstanceId)
      .toBe(getPageContext('https://javdb.com/v/b').pageInstanceId);
    expect(getPageTypeFromUrl('not a URL')).toBe('generic');
    expect(getPageMainId('not a URL')).toBe('');
  });
});
