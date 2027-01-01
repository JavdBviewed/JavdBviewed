/**
 * @file errorClassifier.test.ts
 * @description 共享错误分类器：各类型归类与用户可见标签
 * @module tests/dom
 */
import { describe, expect, it } from 'vitest';

import {
  classifyPreviewFetchError,
  describePreviewFetchErrorKind,
} from '../../apps/extension/src/platform/network/errorClassifier';

describe('classifyPreviewFetchError', () => {
  it('classifies challenge pages from shield markers and status band', () => {
    expect(
      classifyPreviewFetchError({
        text: '<html><head><title>Just a moment...</title></head><body>Enable JavaScript and cookies to continue</body></html>',
      }),
    ).toBe('challenge');
    expect(classifyPreviewFetchError({ text: '<html><body>人机验证</body></html>' })).toBe('challenge');
    expect(classifyPreviewFetchError({ text: '<html><body>Attention Required! | Cloudflare</body></html>' })).toBe('challenge');
    expect(classifyPreviewFetchError({ text: '<html><body>window._cf_chl_opt = {};</body></html>' })).toBe('challenge');
    expect(classifyPreviewFetchError({ status: 403 })).toBe('challenge');
    expect(classifyPreviewFetchError({ status: 429, message: 'too many requests' })).toBe('challenge');
  });

  it('classifies timeouts from status, AbortError and wording', () => {
    expect(classifyPreviewFetchError({ status: 408 })).toBe('timeout');
    expect(classifyPreviewFetchError({ status: 504 })).toBe('timeout');
    expect(classifyPreviewFetchError({ name: 'AbortError', message: 'The operation was aborted' })).toBe('timeout');
    expect(classifyPreviewFetchError('request timed out')).toBe('timeout');
    expect(classifyPreviewFetchError(new Error('请求超时'))).toBe('timeout');
  });

  it('classifies not-found from status and wording', () => {
    expect(classifyPreviewFetchError({ status: 404 })).toBe('notfound');
    expect(classifyPreviewFetchError({ text: '<html><body>没有找到相关资源</body></html>' })).toBe('notfound');
    expect(classifyPreviewFetchError({ text: '404 Not Found' })).toBe('notfound');
    expect(classifyPreviewFetchError({ text: 'No videos found' })).toBe('notfound');
  });

  it('classifies server errors from status and wording', () => {
    expect(classifyPreviewFetchError({ status: 500 })).toBe('server');
    expect(classifyPreviewFetchError({ status: 503, message: 'No response' })).toBe('server');
    expect(classifyPreviewFetchError({ message: 'HTTP 502: Bad Gateway' })).toBe('server');
    expect(classifyPreviewFetchError(new Error('Internal Server Error'))).toBe('server');
  });

  it('classifies structural anomalies from broken JSON or HTML-on-JSON', () => {
    expect(classifyPreviewFetchError({ text: '{"sampleMovieURL":' })).toBe('structure');
    expect(classifyPreviewFetchError({ text: '<html><body>error</body></html>' })).toBe('structure');
    expect(classifyPreviewFetchError({ text: '<html><body>x</body></html>', contentType: 'application/json' })).toBe('structure');
  });

  it('keeps unknown for anything else', () => {
    expect(classifyPreviewFetchError(undefined)).toBe('unknown');
    expect(classifyPreviewFetchError({ status: 0, message: 'No response' })).toBe('unknown');
    expect(classifyPreviewFetchError({ status: 200, text: '<html><body>ok</body></html>' })).toBe('unknown');
  });

  it('labels every kind for user-facing messages', () => {
    expect(describePreviewFetchErrorKind('challenge')).toBe('访问被拦截（验证页）');
    expect(describePreviewFetchErrorKind('timeout')).toBe('请求超时');
    expect(describePreviewFetchErrorKind('notfound')).toBe('内容不存在');
    expect(describePreviewFetchErrorKind('server')).toBe('服务器错误');
    expect(describePreviewFetchErrorKind('structure')).toBe('响应结构异常');
    expect(describePreviewFetchErrorKind('unknown')).toBe('请求失败');
  });
});