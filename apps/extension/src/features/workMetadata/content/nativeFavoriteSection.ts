/**
 * @file nativeFavoriteSection.ts
 * @description 详情页「原站收藏」独立区块：与「收藏到拓展」语义分离
 *   - 能力门控=整块隐藏：探测未就绪/站点未接入时 host.hidden=true，不渲染占位说明（增强=复刻 JavDB 既有行为，画蛇添足即缺陷）
 *   - 只写当前这一片（锚点value必须等于本片番号），不批量、不自动
 *   - 结果三态：已确认成功/已确认失败/结果未确认；unknown 不自动重试，提示手动核对原站
 * @module features/workMetadata/content
 */
import { probeNativeWriteCapability } from '../nativeWriteCapability';
import { writeNativeFavorite } from '../nativeFavoriteWrite';
import { requestLocalMovie } from '../localMovieClient';
import { applyPanelLightTheme } from '../../siteSupport/lightPanelTheme';
import type { SiteContext } from '../../siteSupport';
import styles from './nativeFavoriteSection.css?inline';
import type { NativeWriteCapability, NativeWriteJournalEntry, SiteMovieRef } from '../../../shared/protocols/siteMovie';

export interface NativeFavoriteSection {
  host: HTMLElement;
  update(ref: SiteMovieRef): void;
  dispose(): void;
}
export function createNativeFavoriteSection(context?: SiteContext): NativeFavoriteSection {
  let generation = 0;
  const host = document.createElement('div');
  host.dataset.nativeFavorite = '';
  host.dataset.javdbExtensionOwned = '';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = styles;
  if (context) applyPanelLightTheme(style, context);
  shadow.append(style);
  const section = document.createElement('section');
  section.className = 'native';
  section.setAttribute('aria-label', '原站收藏');
  shadow.append(section);
  const title = document.createElement('header');
  title.textContent = '原站收藏';
  const description = document.createElement('p');
  description.textContent = '写入原站账号的收藏（不是保存到拓展）。仅对当前这一片生效，需要页面处于真实登录态。';
  const status = document.createElement('p');
  status.className = 'status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.textContent = '正在探测页面状态…';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '写入原站收藏';
  button.disabled = true;
  section.append(title, description, status, button);
  let ref: SiteMovieRef | undefined;
  let capability: NativeWriteCapability | undefined;
  let journal: NativeWriteJournalEntry[] = [];
  let busy = false;
  function valid(): boolean {
    return generation === 0 && host.isConnected && !!ref;
  }
  function render(): void {
    const last = journal[journal.length - 1];
    if (!capability) {
      // 探测未回：整块隐藏，不渲染占位（多站点增强铁律：未满足前置=不渲染）
      host.hidden = true;
      button.disabled = true;
      button.textContent = '写入原站收藏';
      status.textContent = '正在探测页面状态…';
      return;
    }
    if (!capability.ready) {
      // 前置未满足（未登录/结构缺失/站点未接入）：整块不占位，仅保留 DOM 供状态翻转
      host.hidden = true;
      button.disabled = true;
      button.textContent = '写入原站收藏';
      status.textContent = capability.reason ?? '页面未满足原站写前置';
      return;
    }
    host.hidden = false;
    if (last && last.result === 'unknown') {
      button.disabled = true;
      button.textContent = '结果未确认';
      status.textContent = '上一次写入结果未确认，请先到原站核对，不会自动重试。';
      return;
    }
    if (last && last.result === 'known-success') {
      button.disabled = true;
      button.textContent = '已写入原站';
      status.textContent = '本片已确认写入原站收藏；如需取消请在原站操作，不会自动反向toggle。';
      return;
    }
    button.disabled = busy;
    button.textContent = last && last.result === 'known-fail' ? '重试写入原站收藏' : '写入原站收藏';
    if (last && last.result === 'known-fail') status.textContent = '上一次写入已确认失败。';
    else status.textContent = '页面已具备原站写前置；确认后将只写入这一片。';
  }
  async function probeAndRender(): Promise<void> {
    if (!ref) return;
    capability = probeNativeWriteCapability(document, ref.siteId);
    try {
      const response = await requestLocalMovie({ type: 'SITE_MOVIE:READ_NATIVE_JOURNAL', ref });
      if (!valid()) return;
      journal = response.nativeJournal ?? [];
    } catch {
      journal = [];
    }
    if (valid()) render();
  }
  function update(nextRef: SiteMovieRef): void {
    if (ref && ref.siteId === nextRef.siteId && ref.externalId === nextRef.externalId) return;
    ref = nextRef;
    journal = [];
    capability = undefined;
    render();
    void probeAndRender();
  }
  button.addEventListener('click', () => {
    if (button.disabled || !ref || !capability || !capability.ready || busy) return;
    const currentRef = ref;
    const currentCapability = capability;
    busy = true;
    render();
    status.textContent = '正在写入原站…';
    void writeNativeFavorite(currentRef, {}).then(outcome => {
      if (!valid()) return;
      if (outcome.kind === 'not-sent') {
        busy = false;
        capability = probeNativeWriteCapability(document, currentRef.siteId);
        render();
        if (capability?.ready) status.textContent = outcome.reason;
        return;
      }
      void requestLocalMovie({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref: currentRef, capability: currentCapability, journal: outcome.entry }).then(response => {
        if (!valid()) return;
        journal = response.nativeJournal ?? [outcome.entry];
        const last = journal[journal.length - 1];
        if (last && last.result === 'known-success') status.textContent = '已确认写入原站收藏。';
        else if (last && last.result === 'known-fail') status.textContent = '已确认原站写入失败；如仍需要，可重试写入原站收藏。';
        else status.textContent = '写入结果未确认；请先到原站核对，系统不会自动重试。';
      }).catch(error => {
        if (valid()) status.textContent = error instanceof Error ? error.message : '写入日志保存失败，请刷新后重试';
      }).finally(() => {
        if (valid()) { busy = false; render(); }
      });
    });
  });
  return {
    host,
    update,
    dispose: () => { generation += 1; host.remove(); },
  };
}
