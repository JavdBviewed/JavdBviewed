/**
 * @file sources.ts
 * @description Dashboard来源资料标签页生命周期与React挂载
 * @module dashboard/tabs
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SourcesPage } from '../../apps/dashboard/pages/sources/SourcesPage';
import '../../ui/styles/globals.css';
import { dashboardTabLifecycle } from './tabLifecycle';
const roots = new WeakMap<Element, Root>();
let unregister: (() => void) | null = null;
let active = false;
function render(host: HTMLElement): void { const root = roots.get(host); if (root) root.render(createElement(SourcesPage, {isActive: active})); }
function setActive(value: boolean): void { active = value; const host = document.getElementById('tab-sources'); if (host) render(host); }
export async function initSourcesTab(): Promise<void> {
  const host = document.getElementById('tab-sources'); if (!host) return;
  if (!unregister) unregister = dashboardTabLifecycle.register('tab-sources', {
    onActive: () => setActive(true), onRestore: () => setActive(true), onHidden: () => setActive(false),
    onDispose: () => { const current = document.getElementById('tab-sources'); const root = current ? roots.get(current) : undefined; try { root?.unmount(); } catch {} if (current) { roots.delete(current); current.replaceChildren(); } unregister?.(); unregister = null; active = false; },
  });
  if (roots.has(host)) { render(host); return; }
  host.replaceChildren(); const mount = document.createElement('div'); mount.dataset.sourcesReactRoot = '1'; host.append(mount); roots.set(host, createRoot(mount)); render(host);
}
